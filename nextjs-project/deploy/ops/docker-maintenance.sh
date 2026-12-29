#!/usr/bin/env bash
set -euo pipefail

# Daily Docker cleanup and verified database backups. Shares a lock with deploys.
# Keeps two rollback images per service and two verified database dumps.
# Usage: docker-maintenance.sh [--dry-run|--scheduled]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCK_FILE="${DOCKER_OPS_LOCK_FILE:-/opt/innerhealth/.docker-ops.lock}"
mode="${1:-}"
if (( $# > 1 )) || [[ $# == 1 && "$mode" != --dry-run && "$mode" != --scheduled ]]; then
  echo "Usage: $0 [--dry-run|--scheduled]" >&2
  exit 2
fi

log() {
  echo "[$(date -Is)] $*"
}

# Start both loggers before opening the locks so they cannot inherit them.
exec > >(tee >(logger -t innerhealth-ops)) 2>&1
trap 'log "docker-maintenance: ERROR at line $LINENO"' ERR

if [[ "$mode" == --scheduled ]]; then
  shift # Only --dry-run is passed on to the retention helpers.
  # Even if a deploy spans two nights, only one cron job may wait or run.
  exec 7>>"${LOCK_FILE}.scheduled"
  flock -n 7 || {
    status=$?
    if (( status != 1 )); then exit "$status"; fi
    log "docker-maintenance: scheduled job already waiting or running"
    exit 0
  }
fi

if [ ! -e "$LOCK_FILE" ]; then
  (umask 022; touch "$LOCK_FILE")
fi
exec 9< "$LOCK_FILE"
flock -n 9 || {
  status=$?
  if (( status != 1 )); then exit "$status"; fi
  if [[ "$mode" != --scheduled ]]; then
    log "docker-maintenance: deploy/maintenance in progress; skipping"
    exit 0
  fi
  log "docker-maintenance: waiting for deploy/maintenance to release the lock"
  flock -x 9
}

log "docker-maintenance: start $mode"

if ! command -v docker >/dev/null 2>&1; then
  log "docker-maintenance: ERROR: docker not found"
  exit 1
fi

python3 "${SCRIPT_DIR}/docker-retention.py" images "$@"
if [[ "$mode" == --dry-run ]]; then
  log "WOULD prune dangling images older than 24h and all unused Docker build cache"
else
  # Saved rollbacks are tagged; only discard old, untagged build artifacts here.
  docker image prune -f --filter until=24h
  docker builder prune -af
fi
python3 "${SCRIPT_DIR}/docker-retention.py" backups "$@"

# Run after the database backup. Never run cleanup as root inside the writable uploads tree.
exec 8>>"${PVZ_PUBLICATION_LOCK_FILE:-/run/lock/innerhealth-pvz-publication.lock}"
if flock -n -x 8; then
  if [[ "$mode" == --dry-run ]]; then set --; else set -- --apply; fi
  nice -n 19 ionice -c3 setpriv --reuid=1001 --regid=1001 --clear-groups --no-new-privs \
    python3 -IB "${SCRIPT_DIR}/pvz-retention.py" "$@"
else
  log "PVZ synchronization in progress; skipping snapshot cleanup"
fi

log "docker-maintenance: done"
