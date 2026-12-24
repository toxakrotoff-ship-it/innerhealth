#!/usr/bin/env bash
set -euo pipefail

# No arguments: manual cache cleanup. Cron always passes --if-needed.
mode="${1:-}"
if (( $# > 1 )) || [[ $# == 1 && "$mode" != --if-needed && "$mode" != --dry-run ]]; then
  echo "Usage: $0 [--if-needed|--dry-run]" >&2
  exit 2
fi

log() {
  logger -t innerhealth-ops -- "build-cache: $*" || echo "build-cache: $*" >&2
  if [[ "$mode" != --if-needed ]]; then echo "build-cache: $*"; fi
}

trap 'log "ERROR at line $LINENO"' ERR
# Hold the same descriptor through the last Docker call. Never wait for a deploy to finish.
lock_file="${DOCKER_OPS_LOCK_FILE:-/opt/innerhealth/.docker-ops.lock}"
if [[ ! -e "$lock_file" ]]; then
  (umask 022; touch "$lock_file")
fi
exec 9< "$lock_file"
flock -n 9 || {
  status=$?
  if (( status != 1 )); then
    log "lock failed (status $status), skipping"
    exit "$status"
  fi
  log "deploy or maintenance in progress, skipping"
  exit 0
}

disk_usage() {
  df -P / | awk 'NR==2 && $5 ~ /^[0-9]+%$/ {sub(/%$/, "", $5); print $5; ok=1} END {exit !ok}'
}

used=$(disk_usage)
if [[ -n "$mode" ]] && (( used < 78 )); then
  log "disk ${used}% below 78%, skipping"
  exit 0
fi

# Also avoid raw Docker builds started outside the deployment scripts.
builds=$(ps -eo comm=,args= | awk '
  $1 ~ /^(docker|docker-compose|docker-buildx|buildctl)$/ && /[[:space:]](build|--build|bake)([[:space:]]|$)/ {n++}
  END {print n+0}')
if (( builds > 0 )); then
  log "build in progress, skipping"
  exit 0
fi

stats=$(docker system df --format '{{.Type}} {{.TotalCount}} {{.Active}}' |
  awk '$1=="Build" && $2=="Cache" {print $3, $4}')
if [[ ! "$stats" =~ ^([0-9]+)[[:space:]]([0-9]+)$ ]]; then
  log "unknown Docker build cache status, skipping"
  exit 1
fi
total=${BASH_REMATCH[1]}
active=${BASH_REMATCH[2]}
if (( active > 0 || total == 0 )); then
  log "disk ${used}%, cache records=$total active=$active, skipping"
  exit 0
fi
if [[ "$mode" == --dry-run ]]; then
  log "disk ${used}%, would prune unused build cache"
  exit 0
fi

log "disk ${used}%, pruning unused build cache"
summary=$(docker builder prune --all --force | tail -n 1)
after=$(disk_usage)
log "done, disk ${used}% -> ${after}%, $summary"
