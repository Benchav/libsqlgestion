#!/usr/bin/env bash
#
# LibSQLite standalone installer.
#
# Installs a dedicated LibSQLite stack on a Linux VPS with Docker.
# It does not touch an existing Coolify installation.
#
# Usage:
#   sudo ./install.sh --domain panel.example.com --email admin@example.com --mode panel
#   sudo ./install.sh --domain panel.example.com --email admin@example.com \
#     --mode full --db-domain db.example.com --dns-provider cloudflare --cf-token ...
#
# Environment overrides:
#   LIBSQLITE_REPO_URL, LIBSQLITE_BRANCH, TRAEFIK_IMAGE, LIBSQL_SERVER_IMAGE
#
set -euo pipefail

REPO_URL_DEFAULT="https://github.com/Benchav/libsqlgestion.git"
BRANCH_DEFAULT="installproyect"
DEFAULT_DIR="/srv/libsqlite"
DEFAULT_NETWORK="libsqlite"
DEFAULT_TRAEFIK_CONTAINER="libsqlite-traefik"
DEFAULT_TRAEFIK_IMAGE="traefik:v3.1"
DEFAULT_LIBSQL_SERVER_IMAGE="ghcr.io/tursodatabase/libsql-server:v0.24.32"

DOMAIN=""
EMAIL=""
MODE=""
DB_DOMAIN=""
DATA_DIR="$DEFAULT_DIR"
PROXY="bundled"
NETWORK=""
TRAEFIK_CONTAINER=""
TRAEFIK_RESOLVER="letsencrypt"
TRAEFIK_ENTRYPOINT="websecure"
TRAEFIK_RESOLVER_SET=0
TRAEFIK_ENTRYPOINT_SET=0
DNS_PROVIDER="cloudflare"
CF_TOKEN="${CF_DNS_API_TOKEN:-}"
INSTALL_DOCKER=0
CONFIGURE_FIREWALL=0
BACKUP_TIMER=1
NON_INTERACTIVE=0
FORCE=0
SOURCE_DIR_ARG=""
BRANCH="${LIBSQLITE_BRANCH:-$BRANCH_DEFAULT}"
REPO_URL="${LIBSQLITE_REPO_URL:-$REPO_URL_DEFAULT}"
TRAEFIK_IMAGE_OVERRIDE="${TRAEFIK_IMAGE:-}"
LIBSQL_SERVER_IMAGE_OVERRIDE="${LIBSQL_SERVER_IMAGE:-}"
TRAEFIK_IMAGE="${TRAEFIK_IMAGE_OVERRIDE:-$DEFAULT_TRAEFIK_IMAGE}"
LIBSQL_SERVER_IMAGE="${LIBSQL_SERVER_IMAGE_OVERRIDE:-$DEFAULT_LIBSQL_SERVER_IMAGE}"
ADMIN_EMAIL=""
ADMIN_PASSWORD=""

info()  { printf '\033[1;34m[install]\033[0m %s\n' "$*"; }
warn()  { printf '\033[1;33m[warn]\033[0m %s\n' "$*" >&2; }
die()   { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

on_error() {
  local code=$?
  trap - ERR
  printf '\033[1;31m[error]\033[0m Installation failed (exit %s). Review the output above.\n' "$code" >&2
  exit "$code"
}
trap on_error ERR

usage() {
  cat <<'EOF'
LibSQLite standalone installer

Required:
  --domain DOMAIN             Panel hostname, e.g. panel.example.com
  --mode panel|full           panel = no public database hostnames
                              full  = public database hostnames (requires --db-domain)

TLS:
  --email EMAIL               Let's Encrypt email (required with bundled Traefik)

Full mode:
  --db-domain DOMAIN          Database wildcard domain, e.g. db.example.com
  --dns-provider NAME         lego DNS provider (default: cloudflare)
  --cf-token TOKEN            Cloudflare API token (or CF_DNS_API_TOKEN env)

Deployment:
  --dir PATH                  Data directory (default: /srv/libsqlite)
  --proxy bundled|external-traefik
                              bundled Traefik (default) or an existing Traefik
  --network NAME              Docker network for the stack / runtimes
  --traefik-container NAME    Traefik container name (for network detection)
  --traefik-resolver NAME     Traefik certificate resolver (default: letsencrypt)
  --traefik-entrypoint NAME   Traefik entrypoint (default: websecure)
  --source-dir PATH           Use a local repository instead of downloading
  --branch NAME               Git branch/tag to download (default: installproyect)
  --repo-url URL              Git repository URL
  --install-docker            Install Docker if it is missing
  --configure-firewall        Open SSH/80/443 with ufw if available
  --no-backup-timer           Do not install the systemd backup timer
  --non-interactive           Fail instead of prompting
  --force                     Allow an existing .env or data directory
  --help                      Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    --db-domain) DB_DOMAIN="${2:-}"; shift 2 ;;
    --dir) DATA_DIR="${2:-}"; shift 2 ;;
    --proxy) PROXY="${2:-}"; shift 2 ;;
    --network) NETWORK="${2:-}"; shift 2 ;;
    --traefik-container) TRAEFIK_CONTAINER="${2:-}"; shift 2 ;;
    --traefik-resolver) TRAEFIK_RESOLVER="${2:-}"; TRAEFIK_RESOLVER_SET=1; shift 2 ;;
    --traefik-entrypoint) TRAEFIK_ENTRYPOINT="${2:-}"; TRAEFIK_ENTRYPOINT_SET=1; shift 2 ;;
    --dns-provider) DNS_PROVIDER="${2:-}"; shift 2 ;;
    --cf-token) CF_TOKEN="${2:-}"; shift 2 ;;
    --source-dir) SOURCE_DIR_ARG="${2:-}"; shift 2 ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --repo-url) REPO_URL="${2:-}"; shift 2 ;;
    --install-docker) INSTALL_DOCKER=1; shift ;;
    --configure-firewall) CONFIGURE_FIREWALL=1; shift ;;
    --no-backup-timer) BACKUP_TIMER=0; shift ;;
    --non-interactive) NON_INTERACTIVE=1; shift ;;
    --force) FORCE=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) die "Unknown option: $1 (use --help)" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "Run as root: sudo bash install.sh ..."
[[ "$(uname -s)" == "Linux" ]] || die "This installer supports Linux only."

if [[ $NON_INTERACTIVE -eq 0 ]]; then
  if [[ -z "$DOMAIN" ]]; then
    read -r -p "Panel domain (e.g. panel.example.com): " DOMAIN
  fi
  if [[ "$PROXY" == "bundled" && -z "$EMAIL" ]]; then
    read -r -p "Email for Let's Encrypt: " EMAIL
  fi
  if [[ -z "$MODE" ]]; then
    read -r -p "Mode [panel/full] (panel): " MODE
    MODE="${MODE:-panel}"
  fi
  if [[ "$MODE" == "full" ]]; then
    if [[ -z "$DB_DOMAIN" ]]; then
      read -r -p "Database wildcard domain (e.g. db.example.com): " DB_DOMAIN
    fi
    if [[ "$PROXY" == "bundled" && -z "$CF_TOKEN" && "$DNS_PROVIDER" == "cloudflare" ]]; then
      read -r -s -p "Cloudflare API token (DNS:Edit): " CF_TOKEN
      printf '\n'
    fi
  fi
fi

MODE="${MODE:-panel}"

[[ -n "$DOMAIN" ]] || die "--domain is required."
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Invalid --domain: $DOMAIN"
case "$MODE" in panel|full) ;; *) die "--mode must be panel or full." ;; esac
case "$PROXY" in bundled|external-traefik) ;; *) die "--proxy must be bundled or external-traefik." ;; esac

if [[ "$PROXY" == "bundled" ]]; then
  [[ -n "$EMAIL" ]] || die "--email is required with bundled Traefik."
  [[ "$EMAIL" == *@*.* ]] || die "Invalid --email: $EMAIL"
  NETWORK="${NETWORK:-$DEFAULT_NETWORK}"
  TRAEFIK_CONTAINER="${TRAEFIK_CONTAINER:-$DEFAULT_TRAEFIK_CONTAINER}"
  TRAEFIK_ENTRYPOINT="${TRAEFIK_ENTRYPOINT:-websecure}"
else
  [[ -n "$NETWORK" ]] || die "--network is required with --proxy external-traefik."
  [[ -n "$TRAEFIK_CONTAINER" ]] || die "--traefik-container is required with --proxy external-traefik."
  TRAEFIK_ENTRYPOINT="${TRAEFIK_ENTRYPOINT:-https}"
  EMAIL="${EMAIL:-admin@example.com}"
fi

if [[ "$MODE" == "full" ]]; then
  [[ -n "$DB_DOMAIN" ]] || die "--db-domain is required with --mode full."
  [[ "$DB_DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Invalid --db-domain: $DB_DOMAIN"
  [[ "$DNS_PROVIDER" != "none" ]] || die "--dns-provider none cannot issue TLS certificates for full mode."
  if [[ "$PROXY" == "bundled" && "$DNS_PROVIDER" == "cloudflare" && -z "$CF_TOKEN" ]]; then
    die "A Cloudflare API token is required for full mode (--cf-token or CF_DNS_API_TOKEN)."
  fi
fi

info "Checking Docker..."
if ! command -v docker >/dev/null 2>&1; then
  if [[ $INSTALL_DOCKER -eq 1 ]]; then
    command -v curl >/dev/null 2>&1 || die "curl is required to install Docker."
    info "Installing Docker Engine and Compose..."
    curl -fsSL https://get.docker.com | sh
    systemctl enable --now docker
  else
    die "Docker is not installed. Install Docker Engine + Compose v2, or re-run with --install-docker."
  fi
fi
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (docker compose version failed)."

if docker ps --format '{{.Names}}' 2>/dev/null | grep -Eq '^(coolify|coolify-proxy)([-_]|$)'; then
  die "Coolify appears to be running on this server. Use docker-compose.coolify.yml as a Coolify resource instead of this installer."
fi

EXISTING_INSTALL=0
EXISTING_DATA=0
if [[ -f "$DATA_DIR/.env" || -f "$DATA_DIR/backend/control.db" ]]; then
  EXISTING_INSTALL=1
fi
if [[ -f "$DATA_DIR/backend/control.db" ]]; then
  EXISTING_DATA=1
fi
if [[ $EXISTING_INSTALL -eq 1 && $FORCE -eq 1 ]]; then
  warn "Existing installation detected. The installer will preserve MASTER_KEY and skip first-admin creation when control.db exists."
  warn "Take a backup before continuing."
fi
if [[ -f "$DATA_DIR/.env" && $FORCE -ne 1 ]]; then
  die "$DATA_DIR/.env already exists. Use --force to overwrite it."
fi
if [[ -f "$DATA_DIR/backend/control.db" && $FORCE -ne 1 ]]; then
  die "$DATA_DIR/backend/control.db already exists. Use --force only if you have a backup."
fi

if [[ $EXISTING_INSTALL -eq 1 && -f "$DATA_DIR/.env" ]]; then
  if [[ -z "$LIBSQL_SERVER_IMAGE_OVERRIDE" ]]; then
    existing_libsql_image="$(grep -E '^LIBSQL_SERVER_IMAGE=' "$DATA_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
    if [[ -n "$existing_libsql_image" ]]; then
      LIBSQL_SERVER_IMAGE="$existing_libsql_image"
    fi
  fi
  if [[ -z "$TRAEFIK_IMAGE_OVERRIDE" ]]; then
    existing_traefik_image="$(grep -E '^TRAEFIK_IMAGE=' "$DATA_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
    if [[ -n "$existing_traefik_image" ]]; then
      TRAEFIK_IMAGE="$existing_traefik_image"
    fi
  fi
  if [[ $TRAEFIK_RESOLVER_SET -eq 0 ]]; then
    existing_resolver="$(grep -E '^TRAEFIK_CERT_RESOLVER=' "$DATA_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
    if [[ -n "$existing_resolver" ]]; then
      TRAEFIK_RESOLVER="$existing_resolver"
    fi
  fi
  if [[ $TRAEFIK_ENTRYPOINT_SET -eq 0 ]]; then
    existing_entrypoint="$(grep -E '^TRAEFIK_ENTRYPOINT=' "$DATA_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
    if [[ -n "$existing_entrypoint" ]]; then
      TRAEFIK_ENTRYPOINT="$existing_entrypoint"
    fi
  fi
fi

if [[ "$PROXY" == "bundled" ]]; then
  port_in_use() {
    local port="$1"
    if command -v ss >/dev/null 2>&1; then
      ss -ltn 2>/dev/null | awk 'NR > 1 { print $4 }' | grep -qE "[:.]${port}$"
    elif command -v netstat >/dev/null 2>&1; then
      netstat -ltn 2>/dev/null | awk 'NR > 2 { print $4 }' | grep -qE "[:.]${port}$"
    else
      return 1
    fi
  }
  for port in 80 443; do
    if port_in_use "$port"; then
      if [[ $EXISTING_INSTALL -eq 1 && $FORCE -eq 1 ]]; then
        warn "Port ${port} is in use; assuming it belongs to the existing LibSQLite stack."
      else
        die "Port ${port} is already in use. Stop the service using it or use --proxy external-traefik."
      fi
    fi
  done
fi

umask 077
mkdir -p "$DATA_DIR/backend" "$DATA_DIR/traefik/letsencrypt" "$DATA_DIR/backups" "$DATA_DIR/scripts"

# Resolve the source tree: local checkout first, then download.
if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
else
  SCRIPT_DIR="$(pwd)"
fi
SOURCE_DIR=""
if [[ -n "$SOURCE_DIR_ARG" ]]; then
  SOURCE_DIR="$SOURCE_DIR_ARG"
elif [[ -f "$SCRIPT_DIR/docker-compose.standalone.yml" ]]; then
  SOURCE_DIR="$SCRIPT_DIR"
fi

if [[ -z "$SOURCE_DIR" || ! -f "$SOURCE_DIR/docker-compose.standalone.yml" ]]; then
  command -v git >/dev/null 2>&1 || die "git is required to download the deployment files."
  SOURCE_DIR="$DATA_DIR/source"
  if [[ ! -f "$SOURCE_DIR/docker-compose.standalone.yml" ]]; then
    info "Downloading LibSQLite deployment files..."
    rm -rf "$SOURCE_DIR"
    GIT_TERMINAL_PROMPT=0 git clone --branch "$BRANCH" "$REPO_URL" "$SOURCE_DIR" \
      || die "Could not clone $REPO_URL ($BRANCH). If the repository is private, clone it and use --source-dir."
  fi
fi

[[ -f "$SOURCE_DIR/docker-compose.standalone.yml" ]] || die "docker-compose.standalone.yml not found in $SOURCE_DIR"
[[ -f "$SOURCE_DIR/docker-compose.standalone.panel.yml" ]] || die "docker-compose.standalone.panel.yml not found in $SOURCE_DIR"
[[ -f "$SOURCE_DIR/docker-compose.external-traefik.yml" ]] || die "docker-compose.external-traefik.yml not found in $SOURCE_DIR"

if [[ "$MODE" == "full" ]]; then
  COMPOSE_FILE_NAME="docker-compose.standalone.yml"
else
  COMPOSE_FILE_NAME="docker-compose.standalone.panel.yml"
fi

# Secrets.
generate_hex() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
  fi
}

MASTER_KEY="$(generate_hex 32)"
GATEWAY_INTERNAL_TOKEN="$(generate_hex 32)"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@${DOMAIN#*.}}"

if [[ $EXISTING_INSTALL -eq 1 ]]; then
  EXISTING_MASTER_KEY=""
  EXISTING_GATEWAY_TOKEN=""
  if [[ -f "$DATA_DIR/.env" ]]; then
    EXISTING_MASTER_KEY="$(grep -E '^MASTER_KEY=' "$DATA_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
    EXISTING_GATEWAY_TOKEN="$(grep -E '^GATEWAY_INTERNAL_TOKEN=' "$DATA_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
  fi
  if [[ -z "$EXISTING_MASTER_KEY" && -f "$DATA_DIR/backend/master.key" ]]; then
    EXISTING_MASTER_KEY="$(tr -d '[:space:]' < "$DATA_DIR/backend/master.key")"
  fi
  if [[ -n "$EXISTING_MASTER_KEY" ]]; then
    MASTER_KEY="$EXISTING_MASTER_KEY"
  else
    warn "No existing MASTER_KEY found; generating a new one."
  fi
  if [[ -n "$EXISTING_GATEWAY_TOKEN" ]]; then
    GATEWAY_INTERNAL_TOKEN="$EXISTING_GATEWAY_TOKEN"
  fi
fi

if [[ $EXISTING_DATA -eq 1 ]]; then
  ADMIN_PASSWORD=""
else
  ADMIN_PASSWORD="Libsqlite-$(generate_hex 8)-Aa1!"
fi

ENV_FILE="$DATA_DIR/.env"
cat > "$ENV_FILE" <<EOF
PANEL_DOMAIN=$DOMAIN
ACME_EMAIL=$EMAIL
MODE=$MODE
DB_PUBLIC_DOMAIN=$DB_DOMAIN
TRAEFIK_DNS_PROVIDER=$DNS_PROVIDER
CF_DNS_API_TOKEN=$CF_TOKEN
LIBSQLITE_DATA_DIR=$DATA_DIR
LIBSQLITE_NETWORK=$NETWORK
TRAEFIK_CONTAINER_NAME=$TRAEFIK_CONTAINER
TRAEFIK_CERT_RESOLVER=$TRAEFIK_RESOLVER
TRAEFIK_ENTRYPOINT=$TRAEFIK_ENTRYPOINT
TRAEFIK_IMAGE=$TRAEFIK_IMAGE
LIBSQL_SERVER_IMAGE=$LIBSQL_SERVER_IMAGE
MASTER_KEY=$MASTER_KEY
ALLOW_PUBLIC_REGISTRATION=false
LIBSQL_RUNTIME_TOKEN_TTL_SECONDS=31536000
SNAPSHOTS_ENABLED=true
SNAPSHOT_LIBSQL_ENABLED=true
ANALYTICS_ENABLED=true
DATABASE_GATEWAY_ENABLED=false
GATEWAY_INTERNAL_TOKEN=$GATEWAY_INTERNAL_TOKEN
EOF
chmod 600 "$ENV_FILE"

# Write the same key to the file the Dockerfile expects. This keeps backups and
# manual recovery consistent even when MASTER_KEY is supplied via .env.
printf '%s' "$MASTER_KEY" > "$DATA_DIR/backend/master.key"
chmod 600 "$DATA_DIR/backend/master.key"

cat > "$DATA_DIR/install.env" <<EOF
LIBSQLITE_DATA_DIR=$DATA_DIR
LIBSQLITE_SOURCE_DIR=$SOURCE_DIR
LIBSQLITE_COMPOSE_FILE=$COMPOSE_FILE_NAME
LIBSQLITE_PROXY=$PROXY
LIBSQLITE_MODE=$MODE
LIBSQLITE_NETWORK=$NETWORK
LIBSQLITE_TRAEFIK_CONTAINER=$TRAEFIK_CONTAINER
LIBSQLITE_PROJECT_NAME=libsqlite
EOF
chmod 600 "$DATA_DIR/install.env"

PROJECT_NAME="libsqlite"
COMPOSE=(docker compose --project-name "$PROJECT_NAME" --env-file "$ENV_FILE" --project-directory "$DATA_DIR" -f "$SOURCE_DIR/$COMPOSE_FILE_NAME")
if [[ "$MODE" == "full" ]]; then
  COMPOSE+=(-f "$SOURCE_DIR/docker-compose.standalone.wildcard.yml")
fi
if [[ "$PROXY" == "bundled" ]]; then
  COMPOSE+=(--profile bundled-traefik)
else
  COMPOSE+=(-f "$SOURCE_DIR/docker-compose.external-traefik.yml")
fi

if [[ "$PROXY" == "external-traefik" ]]; then
  docker network inspect "$NETWORK" >/dev/null 2>&1 \
    || die "Network $NETWORK does not exist. Create it or choose an existing Traefik network."
  docker inspect "$TRAEFIK_CONTAINER" >/dev/null 2>&1 \
    || die "Traefik container $TRAEFIK_CONTAINER does not exist."
  if ! docker inspect -f '{{json .NetworkSettings.Networks}}' "$TRAEFIK_CONTAINER" | grep -Fq "\"$NETWORK\""; then
    info "Connecting Traefik $TRAEFIK_CONTAINER to network $NETWORK..."
    docker network connect "$NETWORK" "$TRAEFIK_CONTAINER"
  fi
fi

info "Validating Compose configuration..."
"${COMPOSE[@]}" config >/dev/null

info "Building and starting the stack..."
if ! "${COMPOSE[@]}" up -d --build; then
  warn "Compose startup failed. Recent logs:"
  "${COMPOSE[@]}" logs --tail=120 2>/dev/null || true
  die "Could not start the stack."
fi

wait_for_service() {
  local service="$1"
  local cid status
  cid="$("${COMPOSE[@]}" ps -q "$service" 2>/dev/null | head -n 1 || true)"
  [[ -n "$cid" ]] || return 1
  for _ in $(seq 1 90); do
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo unknown)"
    case "$status" in
      healthy) return 0 ;;
      unhealthy|dead) return 1 ;;
    esac
    sleep 2
  done
  return 1
}

info "Waiting for backend and frontend health..."
if ! wait_for_service backend; then
  warn "Backend did not become healthy. Recent logs:"
  "${COMPOSE[@]}" logs --tail=120 backend frontend traefik 2>/dev/null || true
  die "Startup failed."
fi
if ! wait_for_service frontend; then
  warn "Frontend did not become healthy. Recent logs:"
  "${COMPOSE[@]}" logs --tail=120 frontend 2>/dev/null || true
  die "Startup failed."
fi

if [[ $EXISTING_DATA -eq 1 ]]; then
  info "Existing control.db detected; skipping first-admin creation."
else
  info "Creating the first administrator..."
  ADMIN_OUTPUT="$(
    "${COMPOSE[@]}" exec -T \
      -e ADMIN_EMAIL="$ADMIN_EMAIL" \
      -e ADMIN_PASSWORD="$ADMIN_PASSWORD" \
      backend node -e '
        const body = JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
        fetch("http://127.0.0.1:5000/api/v1/auth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }).then(async (response) => {
          const text = await response.text();
          if (!response.ok) {
            console.error(text);
            process.exit(1);
          }
          console.log("admin-created");
        }).catch((error) => {
          console.error(error && error.message ? error.message : String(error));
          process.exit(1);
        });
      ' 2>&1
  )" || true
  if grep -q 'admin-created' <<<"$ADMIN_OUTPUT"; then
    info "Administrator created: $ADMIN_EMAIL"
  else
    warn "Automatic admin creation was skipped or failed:"
    warn "$ADMIN_OUTPUT"
    warn "Open https://$DOMAIN and register the first user manually."
  fi
fi

install_scripts() {
  cp "$SOURCE_DIR/deploy/scripts/lib.sh" "$DATA_DIR/scripts/lib.sh"
  cp "$SOURCE_DIR/deploy/scripts/backup.sh" "$DATA_DIR/scripts/backup.sh"
  cp "$SOURCE_DIR/deploy/scripts/restore.sh" "$DATA_DIR/scripts/restore.sh"
  cp "$SOURCE_DIR/deploy/scripts/upgrade.sh" "$DATA_DIR/scripts/upgrade.sh"
  cp "$SOURCE_DIR/deploy/scripts/wait-for-health.sh" "$DATA_DIR/scripts/wait-for-health.sh"
  chmod 700 "$DATA_DIR/scripts/"*.sh
}

install_backup_timer() {
  [[ $BACKUP_TIMER -eq 1 ]] || return 0
  command -v systemctl >/dev/null 2>&1 || { warn "systemd not found; skipping backup timer."; return 0; }
  cp "$SOURCE_DIR/deploy/systemd/libsqlite-backup.service" /etc/systemd/system/libsqlite-backup.service
  cp "$SOURCE_DIR/deploy/systemd/libsqlite-backup.timer" /etc/systemd/system/libsqlite-backup.timer
  sed -i "s|__LIBSQLITE_DIR__|$DATA_DIR|g" /etc/systemd/system/libsqlite-backup.service
  if systemctl daemon-reload && systemctl enable --now libsqlite-backup.timer; then
    info "Backup timer enabled (daily)."
  else
    warn "Could not enable the backup timer. Check systemd and run: systemctl enable --now libsqlite-backup.timer"
  fi
}

install_scripts
install_backup_timer

if [[ $CONFIGURE_FIREWALL -eq 1 ]]; then
  if command -v ufw >/dev/null 2>&1; then
    ufw allow 22/tcp
    ufw allow 80/tcp
    ufw allow 443/tcp
    info "ufw rules added for 22/80/443. Verify with: ufw status"
  else
    warn "ufw not found; configure the firewall manually (allow 22/80/443)."
  fi
fi

printf '\n'
info "Installation complete."
printf '  Panel:    https://%s\n' "$DOMAIN"
printf '  Admin:    %s\n' "$ADMIN_EMAIL"
if [[ -n "$ADMIN_PASSWORD" ]]; then
  printf '  Password: %s\n' "$ADMIN_PASSWORD"
else
  printf '  Password: (existing administrator; use your current credentials)\n'
fi
printf '  Data:     %s\n' "$DATA_DIR"
printf '  Backup:   %s/scripts/backup.sh\n' "$DATA_DIR"
if [[ "$MODE" == "full" ]]; then
  printf '  DB URLs:  https://<database>.<%s>\n' "$DB_DOMAIN"
  printf '  DNS:      create *.%s -> this server (if not already done)\n' "$DB_DOMAIN"
else
  printf '  DB URLs:  disabled (panel-only local SQLite mode)\n'
  printf '  Note:     public libSQL primaries are not available in this mode.\n'
fi
printf '\n'
if [[ -n "$ADMIN_PASSWORD" ]]; then
  warn "Change the administrator password after login."
fi
warn "Back up $DATA_DIR/backend/master.key together with control.db. Losing it makes encrypted tokens unrecoverable."
