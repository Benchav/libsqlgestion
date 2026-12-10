#!/usr/bin/env bash
#
# Restore a LibSQLite backup archive.
#
# The stack, backend and managed libSQL runtimes are stopped during the
# restore. Run this during a maintenance window.
#
# Usage:
#   sudo ./restore.sh --archive /srv/libsqlite/backups/libsqlite-....tar.gz --yes
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib.sh"

ARCHIVE=""
ASSUME_YES=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --archive) ARCHIVE="${2:-}"; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --help|-h)
      sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "Run as root: sudo ./restore.sh --archive ..."
[[ -n "$ARCHIVE" ]] || die "--archive is required."
[[ -f "$ARCHIVE" ]] || die "Archive not found: $ARCHIVE"
require_docker

if [[ -f "${ARCHIVE}.sha256" ]]; then
  expected="$(awk '{ print $1 }' "${ARCHIVE}.sha256")"
  actual="$(sha256sum "$ARCHIVE" | awk '{ print $1 }')"
  [[ "$expected" == "$actual" ]] || die "Checksum mismatch for $ARCHIVE"
  info "Checksum verified."
else
  warn "No .sha256 file found for this archive."
fi

WORK_DIR="$(mktemp -d "${LIBSQLITE_DATA_DIR}/backups/.restore-XXXXXX")"
cleanup() {
  local code=$?
  trap - EXIT
  rm -rf "$WORK_DIR"
  exit "$code"
}
trap cleanup EXIT

info "Extracting archive..."
tar -xzf "$ARCHIVE" -C "$WORK_DIR"
[[ -f "${WORK_DIR}/control/control.db" ]] || die "Archive does not contain control/control.db"

if [[ $ASSUME_YES -ne 1 ]]; then
  warn "This will stop the backend and managed runtimes, then replace:"
  warn "  ${LIBSQLITE_DATA_DIR}/backend/control.db"
  warn "  ${LIBSQLITE_DATA_DIR}/backend/master.key"
  warn "  ${LIBSQLITE_DATA_DIR}/backend/sqlite"
  warn "  ${LIBSQLITE_DATA_DIR}/.env"
  read -r -p "Continue? [y/N] " answer
  [[ "$answer" =~ ^[Yy]$ ]] || die "Cancelled."
fi

# Validate the current compose/source before stopping anything. The archive
# can replace install.env, but the source tree must exist on this server.
if [[ -f "${LIBSQLITE_DATA_DIR}/install.env" && -f "${LIBSQLITE_DATA_DIR}/.env" ]]; then
  load_compose
fi

BACKEND_ID="$(find_backend_container 2>/dev/null || true)"
STOPPED=()
if [[ -n "$BACKEND_ID" ]]; then
  info "Stopping backend and managed runtimes..."
  mapfile -t STOPPED < <(stop_backend_and_runtimes "$BACKEND_ID")
else
  warn "Backend container not found; stopping managed runtimes only."
  mapfile -t STOPPED < <(stop_backend_and_runtimes "")
fi

SAFETY_DIR="${LIBSQLITE_DATA_DIR}/backups/pre-restore-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$SAFETY_DIR"
if [[ -f "${LIBSQLITE_DATA_DIR}/backend/control.db" ]]; then
  cp "${LIBSQLITE_DATA_DIR}/backend/control.db" "${SAFETY_DIR}/control.db"
fi
if [[ -f "${LIBSQLITE_DATA_DIR}/backend/master.key" ]]; then
  cp "${LIBSQLITE_DATA_DIR}/backend/master.key" "${SAFETY_DIR}/master.key"
  chmod 600 "${SAFETY_DIR}/master.key"
fi
info "Safety copy of the current control plane: $SAFETY_DIR"

info "Restoring control plane..."
mkdir -p "${LIBSQLITE_DATA_DIR}/backend"
install -m 600 "${WORK_DIR}/control/control.db" "${LIBSQLITE_DATA_DIR}/backend/control.db"
if [[ -f "${WORK_DIR}/control/master.key" ]]; then
  install -m 600 "${WORK_DIR}/control/master.key" "${LIBSQLITE_DATA_DIR}/backend/master.key"
else
  warn "Archive has no master.key; keeping the current one."
fi

if [[ -f "${WORK_DIR}/config/.env" ]]; then
  install -m 600 "${WORK_DIR}/config/.env" "${LIBSQLITE_DATA_DIR}/.env"
fi
if [[ -f "${WORK_DIR}/config/install.env" ]]; then
  install -m 600 "${WORK_DIR}/config/install.env" "${LIBSQLITE_DATA_DIR}/install.env"
fi

if [[ -d "${WORK_DIR}/data/sqlite" ]]; then
  info "Restoring managed database tree..."
  rm -rf "${LIBSQLITE_DATA_DIR}/backend/sqlite"
  cp -a "${WORK_DIR}/data/sqlite" "${LIBSQLITE_DATA_DIR}/backend/sqlite"
fi
if [[ -d "${WORK_DIR}/data/sqld" ]]; then
  info "Restoring shared sqld data..."
  rm -rf "${LIBSQLITE_DATA_DIR}/sqld"
  cp -a "${WORK_DIR}/data/sqld" "${LIBSQLITE_DATA_DIR}/sqld"
fi

# Reload install.env after restoring it.
if [[ -f "${LIBSQLITE_DATA_DIR}/install.env" ]]; then
  # shellcheck disable=SC1091
  source "${LIBSQLITE_DATA_DIR}/install.env"
fi

load_compose
info "Starting compose services..."
"${COMPOSE[@]}" up -d

if (( ${#STOPPED[@]} > 0 )); then
  info "Starting managed runtimes that were stopped..."
  start_containers "${STOPPED[@]}"
fi

info "Waiting for backend health..."
if ! wait_for_service backend 180; then
  warn "Backend did not become healthy. Recent logs:"
  "${COMPOSE[@]}" logs --tail=120 backend 2>/dev/null || true
  die "Restore finished but the backend is unhealthy."
fi

info "Restore complete. Verify the panel and ERP connections before closing the window."
