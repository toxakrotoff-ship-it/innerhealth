#!/usr/bin/env bash
# Shared disk checks for deploy scripts.
# shellcheck shell=bash

DOCKER_OPS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

acquire_docker_ops_lock() {
  local lock_file="${DOCKER_OPS_LOCK_FILE:-$(cd "${DOCKER_OPS_DIR}/../../.." && pwd)/.docker-ops.lock}"
  if [ ! -e "$lock_file" ]; then
    (umask 022; touch "$lock_file")
  fi
  exec 9< "$lock_file"
  if ! flock -n 9; then
    log "ERROR: another deploy or Docker maintenance is running; retry after it finishes."
    exit 1
  fi
}

save_docker_rollback_images() {
  python3 "${DOCKER_OPS_DIR}/docker-retention.py" snapshot
}

docker_disk_free_mb() {
  df -Pm / | awk 'NR==2 { print $4 }'
}

docker_disk_used_percent() {
  df -P / | awk 'NR==2 { gsub("%", "", $5); print $5 }'
}

require_free_disk_mb() {
  local absolute_min_mb="${1}"
  local target_free_mb="${2:-${TARGET_FREE_MB:-6144}}"
  local free_mb
  free_mb="$(docker_disk_free_mb)"
  if [ -z "${free_mb}" ] || [ "${free_mb}" -lt "${absolute_min_mb}" ]; then
    log "ERROR: only ${free_mb:-0}MB free on /, need at least ${absolute_min_mb}MB for Docker build."
    log "Target is ${target_free_mb}MB. Run ./deploy/ops/prune-docker-build-cache.sh or expand VPS disk."
    exit 1
  fi
  if [ "${free_mb}" -lt "${target_free_mb}" ]; then
    log "WARN: free disk ${free_mb}MB is below target ${target_free_mb}MB, but enough to continue (min ${absolute_min_mb}MB)."
  else
    log "Free disk on /: ${free_mb}MB ($(docker_disk_used_percent || echo 0)% used)"
  fi
}
