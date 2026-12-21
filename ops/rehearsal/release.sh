#!/bin/sh
set -eu

if [ "$#" -ne 2 ] && { [ "$#" -ne 1 ] || [ "$1" != '--rollback' ]; }; then
  echo 'Usage: release.sh IMAGE RELEASE_VERSION or release.sh --rollback' >&2
  exit 2
fi

cd "$(dirname "$0")"
mkdir -p .state
exec 9>.state/release.lock
flock -n 9 || { echo 'Another release is running.' >&2; exit 1; }

if [ "$1" = '--rollback' ]; then
  if [ ! -s .state/previous-image ] || [ ! -s .state/previous-version ]; then
    echo 'No previous healthy release is recorded.' >&2
    exit 1
  fi
  set -- "$(cat .state/previous-image)" "$(cat .state/previous-version)"
fi
case "$1" in *[!a-zA-Z0-9._:/@-]*|'') echo 'Invalid image reference.' >&2; exit 2;; esac
case "$2" in *[!a-zA-Z0-9._-]*|'') echo 'Invalid release version.' >&2; exit 2;; esac

previous_image=
previous_version=
if [ -f .state/current-image ] && [ -f .state/current-version ]; then
  previous_image=$(cat .state/current-image)
  previous_version=$(cat .state/current-version)
fi

deploy() {
  REHEARSAL_IMAGE=$1 RELEASE_VERSION=$2 docker compose up -d --wait --wait-timeout 90 --no-deps app || return 1
  actual=$(curl --fail --silent --show-error "http://127.0.0.1:${REHEARSAL_PORT:-18080}/healthz") || return 1
  EXPECTED_VERSION=$2 HEALTH_RESPONSE=$actual node -e '
    const result = JSON.parse(process.env.HEALTH_RESPONSE);
    if (result.status !== "ok" || result.commit !== process.env.EXPECTED_VERSION) process.exit(1);
  '
}

if ! deploy "$1" "$2"; then
  echo 'Release failed its health check.' >&2
  if [ -n "$previous_image" ] && [ -n "$previous_version" ]; then
    echo 'Restoring the previous healthy release.' >&2
    deploy "$previous_image" "$previous_version" || { echo 'Rollback failed. Inspect the deployment.' >&2; exit 1; }
  fi
  exit 1
fi

if [ -n "$previous_image" ] && [ -n "$previous_version" ]; then
  printf '%s\n' "$previous_image" > .state/previous-image
  printf '%s\n' "$previous_version" > .state/previous-version
fi
printf '%s\n' "$1" > .state/current-image
printf '%s\n' "$2" > .state/current-version
echo "Healthy rehearsal release: $2"
