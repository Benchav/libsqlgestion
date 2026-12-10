#!/bin/sh
# Keep the worker unprivileged. The container starts as root only to fix the
# ownership of the dedicated export volume, then drops to the postgres user
# (also used by the temporary PostgreSQL instance).
set -eu

ROOT="${EXPORT_WORKER_ROOT:-/exports}"
mkdir -p "$ROOT" "$ROOT/incoming" "$ROOT/jobs"

if [ "$(id -u)" = "0" ]; then
  chown postgres:postgres "$ROOT" "$ROOT/incoming" "$ROOT/jobs"
  exec gosu postgres "$@"
fi

exec "$@"
