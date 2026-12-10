#!/usr/bin/env bash
#
# Consistent control-plane backup plus a best-effort data snapshot.
#
# Default (hot): control.db is copied with SQLite VACUUM INTO, and the managed
# database tree is copied while the stack runs. Use --cold during a maintenance
# window if you need a guaranteed consistent copy of every managed database.
#
# Usage:
#   ./backup.sh          # hot control-plane backup + best-effort data copy
#   ./backup.sh --cold   # stop backend + managed runtimes during the copy
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib.sh"

COLD=0
ASSUME_YES=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --cold) COLD=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --help|-h)
      sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
done

require_docker

BACKUP_DIR="${LIBSQLITE_DATA_DIR}/backups"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
MIN_FREE_MB="${BACKUP_MIN_FREE_MB:-1024}"
RCLONE_REMOTE="${BACKUP_RCLONE_REMOTE:-}"
[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || die "BACKUP_RETENTION_DAYS must be an integer."
[[ "$MIN_FREE_MB" =~ ^[0-9]+$ ]] || die "BACKUP_MIN_FREE_MB must be an integer."

mkdir -p "$BACKUP_DIR"
LOCK_DIR="${BACKUP_DIR}/.backup.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  die "Another backup is running (or a stale lock exists at ${LOCK_DIR})."
fi

WORK_DIR=""
RESTART_CONTAINERS=()
cleanup() {
  local code=$?
  trap - EXIT
  if (( ${#RESTART_CONTAINERS[@]} > 0 )); then
    warn "Restarting containers stopped for the cold backup..."
    start_containers "${RESTART_CONTAINERS[@]}"
  fi
  [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]] && rm -rf "$WORK_DIR"
  rmdir "$LOCK_DIR" 2>/dev/null || true
  exit "$code"
}
trap cleanup EXIT

available_kb="$(df -Pk "$BACKUP_DIR" | awk 'NR == 2 { print $4 }')"
[[ "$available_kb" =~ ^[0-9]+$ ]] || die "Could not determine free disk space."
if (( available_kb < MIN_FREE_MB * 1024 )); then
  die "Not enough free space in ${BACKUP_DIR}: ${MIN_FREE_MB} MB required."
fi

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKEND_ID="$(find_backend_container)"
WORK_DIR="$(mktemp -d "${BACKUP_DIR}/.work-XXXXXX")"
mkdir -p "${WORK_DIR}/control" "${WORK_DIR}/config" "${WORK_DIR}/data"

info "Backing up control.db from container ${BACKEND_ID}..."
CONTROL_REL="backups/control-${TIMESTAMP}.db"
CONTROL_HOST="${LIBSQLITE_DATA_DIR}/backend/${CONTROL_REL}"
mkdir -p "${LIBSQLITE_DATA_DIR}/backend/backups"
docker exec -i \
  -e "BACKUP_TARGET=/app/data/${CONTROL_REL}" \
  "$BACKEND_ID" node - <<'NODE'
const sqlite3 = require('sqlite3');
const target = process.env.BACKUP_TARGET;
if (!target) {
  console.error('BACKUP_TARGET is missing');
  process.exit(1);
}
const escaped = target.replace(/'/g, "''");
const source = new sqlite3.Database('/app/data/control.db', sqlite3.OPEN_READONLY);
source.run(`VACUUM INTO '${escaped}'`, (error) => {
  if (error) {
    console.error(error.message);
    source.close(() => process.exit(1));
    return;
  }
  source.close((closeError) => {
    if (closeError) {
      console.error(closeError.message);
      process.exit(1);
    }
    const check = new sqlite3.Database(target, sqlite3.OPEN_READONLY);
    check.get('PRAGMA integrity_check', (checkError, row) => {
      if (checkError) {
        console.error(checkError.message);
        check.close(() => process.exit(1));
        return;
      }
      const result = row && row.integrity_check ? String(row.integrity_check) : 'unknown';
      check.close(() => {
        if (result !== 'ok') {
          console.error(`control.db integrity check failed: ${result}`);
          process.exit(1);
        }
        console.log('control.db backup verified');
      });
    });
  });
});
NODE

[[ -f "$CONTROL_HOST" ]] || die "Control backup was not created: $CONTROL_HOST"
cp "$CONTROL_HOST" "${WORK_DIR}/control/control.db"
chmod 600 "${WORK_DIR}/control/control.db"
rm -f "$CONTROL_HOST"

if [[ -f "${LIBSQLITE_DATA_DIR}/backend/master.key" ]]; then
  cp "${LIBSQLITE_DATA_DIR}/backend/master.key" "${WORK_DIR}/control/master.key"
  chmod 600 "${WORK_DIR}/control/master.key"
else
  warn "master.key not found at ${LIBSQLITE_DATA_DIR}/backend/master.key"
fi

for file in .env install.env; do
  if [[ -f "${LIBSQLITE_DATA_DIR}/${file}" ]]; then
    cp "${LIBSQLITE_DATA_DIR}/${file}" "${WORK_DIR}/config/${file}"
    chmod 600 "${WORK_DIR}/config/${file}"
  fi
done

for file in docker-compose.standalone.yml docker-compose.standalone.panel.yml docker-compose.standalone.wildcard.yml docker-compose.external-traefik.yml; do
  if [[ -f "${LIBSQLITE_SOURCE_DIR:-}/${file}" ]]; then
    cp "${LIBSQLITE_SOURCE_DIR}/${file}" "${WORK_DIR}/config/${file}"
  fi
done

if [[ $COLD -eq 1 ]]; then
  if [[ $ASSUME_YES -ne 1 ]]; then
    warn "Cold backup stops the backend and managed libSQL runtimes. ERP connections will drop."
    read -r -p "Continue? [y/N] " answer
    [[ "$answer" =~ ^[Yy]$ ]] || die "Cancelled."
  fi
  info "Stopping backend and managed runtimes for a consistent copy..."
  mapfile -t stopped < <(stop_backend_and_runtimes "$BACKEND_ID")
  for id in "${stopped[@]}"; do
    [[ -n "$id" ]] && RESTART_CONTAINERS+=("$id")
  done
fi

if [[ -d "${LIBSQLITE_DATA_DIR}/backend/sqlite" ]]; then
  info "Copying managed database tree..."
  cp -a "${LIBSQLITE_DATA_DIR}/backend/sqlite" "${WORK_DIR}/data/sqlite"
fi
if [[ -d "${LIBSQLITE_DATA_DIR}/sqld" ]]; then
  info "Copying shared sqld data..."
  cp -a "${LIBSQLITE_DATA_DIR}/sqld" "${WORK_DIR}/data/sqld"
fi

{
  printf 'timestamp=%s\n' "$TIMESTAMP"
  printf 'hostname=%s\n' "$(hostname 2>/dev/null || echo unknown)"
  printf 'mode=%s\n' "$([[ $COLD -eq 1 ]] && echo cold || echo hot)"
  printf 'retention_days=%s\n' "$RETENTION_DAYS"
  printf 'control_db=consistent VACUUM INTO + integrity_check\n'
  if [[ $COLD -eq 0 ]]; then
    printf 'warning=managed database files were copied while running; use snapshots for guaranteed restore points\n'
  fi
} > "${WORK_DIR}/MANIFEST.txt"

ARCHIVE="${BACKUP_DIR}/libsqlite-${TIMESTAMP}.tar.gz"
info "Creating ${ARCHIVE}..."
tar -czf "$ARCHIVE" -C "$WORK_DIR" .
chmod 600 "$ARCHIVE"
sha256sum "$ARCHIVE" > "${ARCHIVE}.sha256"
chmod 600 "${ARCHIVE}.sha256"

if (( ${#RESTART_CONTAINERS[@]} > 0 )); then
  info "Restarting containers stopped for the cold backup..."
  start_containers "${RESTART_CONTAINERS[@]}"
  RESTART_CONTAINERS=()
fi

info "Pruning backups older than ${RETENTION_DAYS} days..."
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'libsqlite-*.tar.gz' -mtime +"$RETENTION_DAYS" -delete
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'libsqlite-*.tar.gz.sha256' -mtime +"$RETENTION_DAYS" -delete

if [[ -n "$RCLONE_REMOTE" ]]; then
  command -v rclone >/dev/null 2>&1 || die "rclone is required for BACKUP_RCLONE_REMOTE."
  info "Uploading backup to ${RCLONE_REMOTE}..."
  rclone copy "$ARCHIVE" "$RCLONE_REMOTE"
  rclone copy "${ARCHIVE}.sha256" "$RCLONE_REMOTE"
fi

info "Backup complete: ${ARCHIVE}"
