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
  DOCKER_OPS_LOCK_HELD=1
}

save_docker_rollback_images() {
  python3 "${DOCKER_OPS_DIR}/docker-retention.py" snapshot
}

deployment_services_ready() {
  local running service
  running="$(docker compose ps --status running --services)" || return 1
  for service in app db nginx telegram-bot telegram-bot-sprint max-bot max-bot-sprint; do
    grep -Fxq "$service" <<<"$running" || return 1
  done
  # Use the internal network so a proxy or a cached response cannot mask a failed app.
  docker compose exec -T nginx wget -q -T 4 -O /dev/null \
    --header='Host: innerhealth.ru' http://app:3000/cart </dev/null
}

finish_docker_deploy() {
  # The release and its final rotation share one lock. No cleanup on an error path.
  if [[ ${DOCKER_OPS_LOCK_HELD:-0} != 1 ]] || ! flock -n 9; then
    log "ERROR: missing deploy lock, skipping image rotation."
    return 1
  fi
  local attempt
  for attempt in {1..15}; do
    if deployment_services_ready; then
      log "Deployment healthy. Rotating older project images."
      python3 "${DOCKER_OPS_DIR}/docker-retention.py" images || return 1
      log "Free disk after image rotation: $(docker_disk_free_mb) MiB."
      return 0
    fi
    sleep 2
  done
  log "ERROR: deployment health check failed, keeping all images."
  return 1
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
