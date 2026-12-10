#!/usr/bin/env bash
#
# Export a SQLite/libSQL file to a validated PostgreSQL logical dump.
#
# The tool:
#   1. opens the source read-only and creates a consistent SQLite snapshot;
#   2. starts an isolated PostgreSQL container;
#   3. loads the snapshot with pgloader;
#   4. compares table row counts;
#   5. dumps the result with pg_dump;
#   6. restores the dump into a second database and validates it again.
#
# It never modifies the source database and never publishes PostgreSQL ports.
#
# Requirements: docker, python3, sha256sum, timeout.
#
# Usage:
#   ./export-postgres.sh --db-file /path/database.db --output-dir ./exports
#   ./export-postgres.sh --db-file /path/database.db --name erp --keep
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_PG_IMAGE="postgres:16-alpine"
DEFAULT_PGLOADER_IMAGE="dimitri/pgloader:v3.6.7"

DB_FILE=""
OUTPUT_DIR=""
NAME=""
PG_IMAGE="${POSTGRES_EXPORT_PG_IMAGE:-$DEFAULT_PG_IMAGE}"
PGLOADER_IMAGE="${POSTGRES_EXPORT_PGLOADER_IMAGE:-$DEFAULT_PGLOADER_IMAGE}"
TIMEOUT_SECONDS="${POSTGRES_EXPORT_TIMEOUT_SECONDS:-1800}"
KEEP=0
ALLOW_PARTIAL=0

info() { printf '\033[1;34m[export]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Export SQLite/libSQL to a validated PostgreSQL dump.

Required:
  --db-file PATH          SQLite/libSQL file to export

Optional:
  --output-dir PATH       Directory for .sql/.dump/manifest (default: ./exports)
  --name NAME             Output base name (default: source file stem)
  --pg-image IMAGE        PostgreSQL image (default: postgres:16-alpine)
  --pgloader-image IMAGE  pgloader image (default: dimitri/pgloader:v3.6.7)
  --timeout SECONDS       pgloader timeout (default: 1800)
  --allow-partial         Keep dumps even when row-count validation differs
  --keep                  Keep temporary containers/network for debugging
  --help                  Show this help

Environment:
  POSTGRES_EXPORT_PG_IMAGE
  POSTGRES_EXPORT_PGLOADER_IMAGE
  POSTGRES_EXPORT_TIMEOUT_SECONDS
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --db-file) DB_FILE="${2:-}"; shift 2 ;;
    --output-dir) OUTPUT_DIR="${2:-}"; shift 2 ;;
    --name) NAME="${2:-}"; shift 2 ;;
    --pg-image) PG_IMAGE="${2:-}"; shift 2 ;;
    --pgloader-image) PGLOADER_IMAGE="${2:-}"; shift 2 ;;
    --timeout) TIMEOUT_SECONDS="${2:-}"; shift 2 ;;
    --allow-partial) ALLOW_PARTIAL=1; shift ;;
    --keep) KEEP=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) die "Unknown option: $1 (use --help)" ;;
  esac
done

[[ -n "$DB_FILE" ]] || die "--db-file is required."
[[ -f "$DB_FILE" ]] || die "Source database not found: $DB_FILE"
[[ "$TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "--timeout must be an integer."
command -v docker >/dev/null 2>&1 || die "docker is required."
docker info >/dev/null 2>&1 || die "Cannot talk to the Docker daemon."
command -v python3 >/dev/null 2>&1 || die "python3 is required for the source snapshot and validation."
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required."
command -v timeout >/dev/null 2>&1 || die "timeout is required."

if [[ -z "$OUTPUT_DIR" ]]; then
  OUTPUT_DIR="${SCRIPT_DIR}/exports"
fi
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd -- "$OUTPUT_DIR" && pwd)"
if [[ -z "$NAME" ]]; then
  NAME="$(basename "$DB_FILE")"
  NAME="${NAME%.*}"
fi
[[ "$NAME" =~ ^[A-Za-z0-9._-]+$ ]] || die "--name may only contain letters, numbers, dots, underscores and dashes."

random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    od -An -N "$1" -tx1 /dev/urandom | tr -d ' \n'
  fi
}

WORK_DIR="$(mktemp -d)"
SNAPSHOT="${WORK_DIR}/source.db"
SOURCE_COUNTS="${WORK_DIR}/source-counts.tsv"
SOURCE_OBJECTS="${WORK_DIR}/source-objects.tsv"
PG_PASSWORD="$(random_hex 16)"
PG_CONTAINER="libsqlite-export-pg-$$"
LOADER_CONTAINER="libsqlite-export-loader-$$"
NETWORK="libsqlite-export-$$"
LOAD_FILE="${WORK_DIR}/load.load"

cleanup() {
  local code=$?
  trap - EXIT
  if [[ $KEEP -eq 1 ]]; then
    warn "Keeping containers ${PG_CONTAINER}/${LOADER_CONTAINER} and network ${NETWORK}."
    warn "Work directory: ${WORK_DIR}"
  else
    docker rm -f "$LOADER_CONTAINER" >/dev/null 2>&1 || true
    docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
    docker network rm "$NETWORK" >/dev/null 2>&1 || true
    rm -rf "$WORK_DIR"
  fi
  exit "$code"
}
trap cleanup EXIT

info "Creating a consistent SQLite snapshot..."
python3 - "$DB_FILE" "$SNAPSHOT" "$SOURCE_COUNTS" "$SOURCE_OBJECTS" <<'PY'
import json
import sqlite3
import sys

source_path, snapshot_path, counts_path, objects_path = sys.argv[1:5]
source = sqlite3.connect(f"file:{source_path}?mode=ro", uri=True)
source.execute("PRAGMA busy_timeout = 30000")
source.execute("PRAGMA foreign_keys = ON")

integrity = source.execute("PRAGMA integrity_check").fetchone()
if not integrity or integrity[0] != "ok":
    print(f"source integrity check failed: {integrity[0] if integrity else 'unknown'}", file=sys.stderr)
    sys.exit(1)

snapshot = sqlite3.connect(snapshot_path)
source.backup(snapshot)
source.close()

objects = snapshot.execute(
    "SELECT type, name, COALESCE(sql, '') FROM sqlite_master "
    "WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'view', 'trigger') "
    "ORDER BY type, name"
).fetchall()

virtual_tables = {
    name for kind, name, sql in objects
    if kind == "table" and sql.lstrip().upper().startswith("CREATE VIRTUAL TABLE")
}
shadow_suffixes = ("_data", "_idx", "_content", "_docsize", "_config")
shadow_tables = {
    name for kind, name, sql in objects
    if kind == "table" and any(name.startswith(virtual + suffix) for virtual in virtual_tables for suffix in shadow_suffixes)
}

# pgloader does not export views, triggers or virtual tables reliably. Remove
# them from the disposable snapshot so the load contains only ordinary tables.
# The objects are still recorded in the manifest as not verified.
for kind, name, sql in objects:
    quoted = '"' + name.replace('"', '""') + '"'
    if kind == "view":
        snapshot.execute(f"DROP VIEW IF EXISTS {quoted}")
    elif kind == "trigger":
        snapshot.execute(f"DROP TRIGGER IF EXISTS {quoted}")
    elif kind == "table" and (name in virtual_tables or name in shadow_tables):
        snapshot.execute(f"DROP TABLE IF EXISTS {quoted}")
snapshot.commit()
snapshot.close()

check = sqlite3.connect(f"file:{snapshot_path}?mode=ro", uri=True)
integrity = check.execute("PRAGMA integrity_check").fetchone()
if not integrity or integrity[0] != "ok":
    print(f"snapshot integrity check failed: {integrity[0] if integrity else 'unknown'}", file=sys.stderr)
    sys.exit(1)

tables = []
for kind, name, sql in objects:
    if kind != "table" or name in virtual_tables or name in shadow_tables:
        continue
    tables.append(name)

counts = []
for table in tables:
    quoted = '"' + table.replace('"', '""') + '"'
    counts.append((table, check.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0]))

with open(counts_path, "w", encoding="utf-8") as handle:
    for table, count in counts:
        handle.write(f"{table}\t{count}\n")

with open(objects_path, "w", encoding="utf-8") as handle:
    for kind, name, sql in objects:
        handle.write(f"{kind}\t{name}\t{sql}\n")
        if kind == "view" or kind == "trigger" or name in virtual_tables:
            print(f"not verified by pgloader: {kind} {name}", file=sys.stderr)

check.close()
PY

[[ -s "$SOURCE_COUNTS" ]] || die "Source has no user tables to export."
SOURCE_SHA="$(sha256sum "$SNAPSHOT" | awk '{ print $1 }')"
SOURCE_BYTES="$(stat -c %s "$SNAPSHOT")"
SOURCE_TABLES="$(wc -l < "$SOURCE_COUNTS" | tr -d ' ')"
SOURCE_ROWS="$(awk -F'\t' '{ total += $2 } END { print total + 0 }' "$SOURCE_COUNTS")"
info "Snapshot ready: ${SOURCE_TABLES} tables, ${SOURCE_ROWS} rows, sha256 ${SOURCE_SHA:0:12}..."

cat > "$LOAD_FILE" <<EOF
LOAD DATABASE
     FROM sqlite:///work/source.db
     INTO postgresql://postgres:${PG_PASSWORD}@${PG_CONTAINER}:5432/export

 WITH include drop,
      create tables,
      create indexes,
      reset sequences
;
EOF

info "Starting isolated PostgreSQL..."
docker network create "$NETWORK" >/dev/null
docker run -d --name "$PG_CONTAINER" --network "$NETWORK" \
  -e POSTGRES_PASSWORD="$PG_PASSWORD" \
  -e POSTGRES_DB=export \
  "$PG_IMAGE" >/dev/null

ready=0
for _ in $(seq 1 60); do
  if docker exec "$PG_CONTAINER" pg_isready -U postgres -d export >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[[ $ready -eq 1 ]] || {
  docker logs "$PG_CONTAINER" --tail=80 >&2 || true
  die "PostgreSQL did not become ready."
}

info "Verifying pgloader image..."
docker run --rm --entrypoint pgloader "$PGLOADER_IMAGE" --version >/dev/null \
  || die "pgloader image does not contain a working pgloader binary: $PGLOADER_IMAGE"

info "Loading snapshot with pgloader..."
PGLOADER_LOG="${OUTPUT_DIR}/${NAME}.pgloader.log"
set +e
timeout --signal=TERM --kill-after=30 "$TIMEOUT_SECONDS" \
  docker run --rm --name "$LOADER_CONTAINER" --network "$NETWORK" \
    -v "${SNAPSHOT}:/work/source.db:ro" \
    -v "${LOAD_FILE}:/work/load.load:ro" \
    --entrypoint pgloader "$PGLOADER_IMAGE" /work/load.load \
    >"$PGLOADER_LOG" 2>&1
LOADER_CODE=$?
set -e
if [[ $LOADER_CODE -ne 0 ]]; then
  tail -n 120 "$PGLOADER_LOG" >&2 || true
  die "pgloader failed with exit ${LOADER_CODE}. Log: ${PGLOADER_LOG}"
fi

target_counts() {
  local database="$1"
  local output="$2"
  docker exec "$PG_CONTAINER" psql -U postgres -d "$database" -At -F $'\t' -c "
    SELECT tablename,
           (xpath('/row/cnt/text()',
                  query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text::bigint
    FROM pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename;
  " > "$output"
}

TARGET_COUNTS="${WORK_DIR}/target-counts.tsv"
target_counts export "$TARGET_COUNTS"

VALIDATION="ok"
if ! python3 - "$SOURCE_COUNTS" "$TARGET_COUNTS" <<'PY'
import sys

source_path, target_path = sys.argv[1:3]

def load(path):
    result = {}
    duplicates = set()
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.rstrip("\n")
            if not line:
                continue
            name, count = line.split("\t", 1)
            key = name.lower()
            if key in result:
                duplicates.add(name)
            result[key] = int(count)
    return result, duplicates

source, source_duplicates = load(source_path)
target, _ = load(target_path)
missing = sorted(set(source) - set(target))
extra = sorted(set(target) - set(source))
mismatched = sorted(name for name in source if name in target and source[name] != target[name])

if source_duplicates:
    print(f"source has case-insensitive duplicate table names: {', '.join(sorted(source_duplicates))}", file=sys.stderr)
if missing:
    print(f"missing tables in PostgreSQL: {', '.join(missing)}", file=sys.stderr)
if extra:
    print(f"unexpected tables in PostgreSQL: {', '.join(extra)}", file=sys.stderr)
if mismatched:
    for name in mismatched:
        print(f"row count mismatch {name}: source={source[name]} target={target[name]}", file=sys.stderr)
if source_duplicates or missing or extra or mismatched:
    sys.exit(1)
PY
then
  VALIDATION="mismatch"
fi

info "Dumping PostgreSQL..."
docker exec "$PG_CONTAINER" pg_dump -U postgres -d export --no-owner --no-privileges --format=plain --file=/tmp/export.sql
docker exec "$PG_CONTAINER" pg_dump -U postgres -d export --no-owner --no-privileges --format=custom --file=/tmp/export.dump

info "Restoring dump into a clean validation database..."
docker exec "$PG_CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS export_verify;" >/dev/null
docker exec "$PG_CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE export_verify;" >/dev/null
docker exec "$PG_CONTAINER" psql -U postgres -d export_verify -v ON_ERROR_STOP=1 -f /tmp/export.sql >/dev/null

VERIFY_COUNTS="${WORK_DIR}/verify-counts.tsv"
target_counts export_verify "$VERIFY_COUNTS"
if ! diff -u "$TARGET_COUNTS" "$VERIFY_COUNTS" >/dev/null; then
  VALIDATION="restore-mismatch"
fi

SQL_OUT="${OUTPUT_DIR}/${NAME}.postgres.sql"
DUMP_OUT="${OUTPUT_DIR}/${NAME}.postgres.dump"
if [[ "$VALIDATION" != "ok" && $ALLOW_PARTIAL -ne 1 ]]; then
  warn "Validation failed (${VALIDATION}); dumps are kept under a .unvalidated suffix for inspection."
  SQL_OUT="${SQL_OUT}.unvalidated"
  DUMP_OUT="${DUMP_OUT}.unvalidated"
fi

docker cp "${PG_CONTAINER}:/tmp/export.sql" "$SQL_OUT"
docker cp "${PG_CONTAINER}:/tmp/export.dump" "$DUMP_OUT"
chmod 600 "$SQL_OUT" "$DUMP_OUT"

MANIFEST="${OUTPUT_DIR}/${NAME}.manifest.txt"
{
  printf 'source_file=%s\n' "$DB_FILE"
  printf 'snapshot_sha256=%s\n' "$SOURCE_SHA"
  printf 'snapshot_bytes=%s\n' "$SOURCE_BYTES"
  printf 'created_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'postgres_image=%s\n' "$PG_IMAGE"
  printf 'pgloader_image=%s\n' "$PGLOADER_IMAGE"
  printf 'source_tables=%s\n' "$SOURCE_TABLES"
  printf 'source_rows=%s\n' "$SOURCE_ROWS"
  printf 'validation=%s\n' "$VALIDATION"
  printf 'sql_file=%s\n' "$(basename "$SQL_OUT")"
  printf 'dump_file=%s\n' "$(basename "$DUMP_OUT")"
  printf 'pgloader_log=%s\n' "$(basename "$PGLOADER_LOG")"
  printf '\nunsupported_or_not_verified_objects:\n'
  awk -F'\t' '$1 == "view" || $1 == "trigger" || ($1 == "table" && $3 ~ /^CREATE VIRTUAL TABLE/) { print "  " $1 ": " $2 }' "$SOURCE_OBJECTS"
  printf '\ntable_counts:\n'
  awk -F'\t' '{ printf "  %s=%s\n", $1, $2 }' "$SOURCE_COUNTS"
} > "$MANIFEST"
chmod 600 "$MANIFEST" "$PGLOADER_LOG"

if [[ "$VALIDATION" != "ok" ]]; then
  warn "PostgreSQL export validation failed: ${VALIDATION}"
  warn "Inspect ${MANIFEST} and ${PGLOADER_LOG}."
  [[ $ALLOW_PARTIAL -eq 1 ]] || exit 2
fi

info "Validation: ${VALIDATION}"
info "SQL:      ${SQL_OUT}"
info "Custom:   ${DUMP_OUT}"
info "Manifest: ${MANIFEST}"
info "Log:      ${PGLOADER_LOG}"
