#!/usr/bin/env bash
#
# Wait for the standalone backend and frontend health checks.
#
# Usage:
#   ./wait-for-health.sh [timeout-seconds]
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/lib.sh"

TIMEOUT="${1:-180}"
[[ "$TIMEOUT" =~ ^[0-9]+$ ]] || die "Timeout must be an integer."
require_docker
load_compose

info "Waiting for backend health (${TIMEOUT}s)..."
wait_for_service backend "$TIMEOUT" || die "Backend is not healthy."
info "Waiting for frontend health (${TIMEOUT}s)..."
wait_for_service frontend "$TIMEOUT" || die "Frontend is not healthy."
info "All services are healthy."
