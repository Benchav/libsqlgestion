#!/usr/bin/env bash
# Shared helpers for LibSQLite host-side scripts.
set -euo pipefail

LIBSQLITE_DATA_DIR="${LIBSQLITE_DATA_DIR:-/srv/libsqlite}"
if [[ -f "${LIBSQLITE_DATA_DIR}/install.env" ]]; then
  # shellcheck disable=SC1091
  source "${LIBSQLITE_DATA_DIR}/install.env"
fi

LIBSQLITE_PROJECT_NAME="${LIBSQLITE_PROJECT_NAME:-libsqlite}"
LIBSQLITE_NETWORK="${LIBSQLITE_NETWORK:-libsqlite}"
LIBSQLITE_MODE="${LIBSQLITE_MODE:-panel}"
LIBSQLITE_PROXY="${LIBSQLITE_PROXY:-bundled}"

info() { printf '\033[1;34m[libsqlite]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

require_docker() {
  command -v docker >/dev/null 2>&1 || die "Docker is not installed."
  docker info >/dev/null 2>&1 || die "Cannot talk to the Docker daemon."
}

load_compose() {
  [[ -n "${LIBSQLITE_SOURCE_DIR:-}" ]] || die "LIBSQLITE_SOURCE_DIR is missing from ${LIBSQLITE_DATA_DIR}/install.env"
  [[ -n "${LIBSQLITE_COMPOSE_FILE:-}" ]] || die "LIBSQLITE_COMPOSE_FILE is missing from ${LIBSQLITE_DATA_DIR}/install.env"
  [[ -f "${LIBSQLITE_DATA_DIR}/.env" ]] || die "${LIBSQLITE_DATA_DIR}/.env is missing."
  [[ -f "${LIBSQLITE_SOURCE_DIR}/${LIBSQLITE_COMPOSE_FILE}" ]] || die "Compose file not found: ${LIBSQLITE_SOURCE_DIR}/${LIBSQLITE_COMPOSE_FILE}"
  COMPOSE=(
    docker compose
    --project-name "$LIBSQLITE_PROJECT_NAME"
    --env-file "${LIBSQLITE_DATA_DIR}/.env"
    --project-directory "$LIBSQLITE_DATA_DIR"
    -f "${LIBSQLITE_SOURCE_DIR}/${LIBSQLITE_COMPOSE_FILE}"
  )
  if [[ "$LIBSQLITE_MODE" == "full" ]]; then
    [[ -f "${LIBSQLITE_SOURCE_DIR}/docker-compose.standalone.wildcard.yml" ]] \
      || die "Wildcard compose override not found."
    COMPOSE+=(-f "${LIBSQLITE_SOURCE_DIR}/docker-compose.standalone.wildcard.yml")
  fi
  if [[ "$LIBSQLITE_PROXY" == "bundled" ]]; then
    COMPOSE+=(--profile bundled-traefik)
  else
    [[ -f "${LIBSQLITE_SOURCE_DIR}/docker-compose.external-traefik.yml" ]] \
      || die "External Traefik compose override not found."
    COMPOSE+=(-f "${LIBSQLITE_SOURCE_DIR}/docker-compose.external-traefik.yml")
  fi
}

find_backend_container() {
  if [[ -n "${LIBSQLITE_BACKEND_CONTAINER:-}" ]]; then
    docker inspect "$LIBSQLITE_BACKEND_CONTAINER" >/dev/null 2>&1 \
      || die "Backend container ${LIBSQLITE_BACKEND_CONTAINER} does not exist."
    printf '%s\n' "$LIBSQLITE_BACKEND_CONTAINER"
    return 0
  fi

  local id
  id="$(docker ps -q \
    --filter "label=com.docker.compose.service=backend" \
    --filter "label=com.docker.compose.project=${LIBSQLITE_PROJECT_NAME}" \
    | head -n 1 || true)"
  if [[ -z "$id" ]]; then
    id="$(docker ps -q --filter "label=com.docker.compose.service=backend" | head -n 1 || true)"
  fi
  if [[ -z "$id" ]]; then
    id="$(docker ps -q --filter "name=libsqlite-backend" | head -n 1 || true)"
  fi
  [[ -n "$id" ]] || die "Backend container not found. Set LIBSQLITE_BACKEND_CONTAINER to the exact container name or ID."
  printf '%s\n' "$id"
}

managed_runtime_containers() {
  docker ps -q --filter "label=libsqlite.managed=true" || true
}

container_health() {
  local container="$1"
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container" 2>/dev/null || echo unknown
}

wait_for_service() {
  local service="$1"
  local timeout_seconds="${2:-180}"
  local waited=0
  local cid status
  cid="$("${COMPOSE[@]}" ps -q "$service" 2>/dev/null | head -n 1 || true)"
  [[ -n "$cid" ]] || return 1
  while (( waited < timeout_seconds )); do
    status="$(container_health "$cid")"
    case "$status" in
      healthy) return 0 ;;
      unhealthy|dead) return 1 ;;
    esac
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

stop_backend_and_runtimes() {
  local backend_id="$1"
  local stopped=()
  local id
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    if [[ "$id" != "$backend_id" ]] && docker inspect -f '{{.State.Running}}' "$id" 2>/dev/null | grep -q true; then
      docker stop --time 30 "$id" >/dev/null
      stopped+=("$id")
    fi
  done < <(managed_runtime_containers)

  if docker inspect -f '{{.State.Running}}' "$backend_id" 2>/dev/null | grep -q true; then
    docker stop --time 30 "$backend_id" >/dev/null
    stopped+=("$backend_id")
  fi

  printf '%s\n' "${stopped[@]:-}"
}

start_containers() {
  local -a containers=("$@")
  local id
  for id in "${containers[@]}"; do
    [[ -n "$id" ]] || continue
    docker start "$id" >/dev/null 2>&1 || warn "Could not start container $id"
  done
}
