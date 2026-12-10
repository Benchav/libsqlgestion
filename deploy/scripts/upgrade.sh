#!/usr/bin/env bash
#
# Upgrade a standalone LibSQLite deployment.
#
# The script always creates a backup first, then pulls the configured source
# branch and rebuilds the stack. It never upgrades a Coolify-managed stack.
#
# Usage:
#   sudo ./upgrade.sh --yes
#   sudo ./upgrade.sh --yes --cold-backup
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib.sh"

ASSUME_YES=0
COLD_BACKUP=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --yes|-y) ASSUME_YES=1; shift ;;
    --cold-backup) COLD_BACKUP=1; shift ;;
    --help|-h)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "Run as root: sudo ./upgrade.sh"
[[ -f "${LIBSQLITE_DATA_DIR}/install.env" ]] || die "This is not a standalone installation (install.env is missing)."
require_docker
load_compose

if [[ $ASSUME_YES -ne 1 ]]; then
  warn "This will back up, update source and rebuild the stack."
  read -r -p "Continue? [y/N] " answer
  [[ "$answer" =~ ^[Yy]$ ]] || die "Cancelled."
fi

info "Creating a pre-upgrade backup..."
if [[ $COLD_BACKUP -eq 1 ]]; then
  "${SCRIPT_DIR}/backup.sh" --cold --yes
else
  "${SCRIPT_DIR}/backup.sh"
fi

PREV_COMMIT=""
if git -C "$LIBSQLITE_SOURCE_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  PREV_COMMIT="$(git -C "$LIBSQLITE_SOURCE_DIR" rev-parse HEAD)"
  info "Updating source at ${LIBSQLITE_SOURCE_DIR}..."
  git -C "$LIBSQLITE_SOURCE_DIR" fetch --all --tags
  if ! git -C "$LIBSQLITE_SOURCE_DIR" pull --ff-only; then
    die "git pull --ff-only failed. Resolve the source tree manually. Previous commit: ${PREV_COMMIT}"
  fi
else
  warn "Source directory is not a git checkout; rebuilding the current files only."
fi

info "Rebuilding and restarting the stack..."
"${COMPOSE[@]}" up -d --build

info "Waiting for backend and frontend health..."
if ! wait_for_service backend 180; then
  "${COMPOSE[@]}" logs --tail=120 backend 2>/dev/null || true
  if [[ -n "$PREV_COMMIT" ]]; then
    warn "Rollback: git -C ${LIBSQLITE_SOURCE_DIR} checkout ${PREV_COMMIT} && docker compose ... up -d --build"
  fi
  die "Upgrade failed: backend is unhealthy."
fi
if ! wait_for_service frontend 180; then
  "${COMPOSE[@]}" logs --tail=120 frontend 2>/dev/null || true
  if [[ -n "$PREV_COMMIT" ]]; then
    warn "Rollback: git -C ${LIBSQLITE_SOURCE_DIR} checkout ${PREV_COMMIT} && docker compose ... up -d --build"
  fi
  die "Upgrade failed: frontend is unhealthy."
fi

info "Upgrade complete."
