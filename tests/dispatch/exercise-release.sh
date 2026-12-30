#!/bin/sh
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
deploy_dir=$root/ops/deploy
export COMPOSE_PROJECT_NAME=ordertrail-app-release-ci
export ORDERTRAIL_RUNTIME_DIR="$root/tests/dispatch"
export ORDERTRAIL_RUNTIME_ENTRY=container-runtime.mjs
export ORDERTRAIL_PORT=6182 APP_ORIGIN=http://127.0.0.1:6182
export POSTGRES_USER=release_ci POSTGRES_DB=release_ci POSTGRES_PASSWORD=release-ci-only
export DATABASE_URL=postgresql://release_ci:release-ci-only@db:5432/release_ci
export GRAFANA_PASSWORD=release-ci-only
tested_image=${ORDERTRAIL_IMAGE:?Set the tested OrderTrail image}
tested_commit=${RELEASE_COMMIT:?Set the tested OrderTrail commit}
second_image=ordertrail-app:release-rehearsal
second_commit=${tested_commit}-rehearsal

compose() { docker compose -f "$deploy_dir/compose.yaml" "$@"; }
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then compose logs --no-color || true; fi
  compose down --volumes
}
trap cleanup EXIT

docker build --build-arg "RELEASE_COMMIT=$second_commit" -t "$second_image" "$root"
sh "$deploy_dir/release.sh" "$tested_image" "$tested_commit"
node "$root/tests/dispatch/release-smoke.mjs" record-receipt
sh "$deploy_dir/release.sh" "$second_image" "$second_commit"
node "$root/tests/dispatch/release-smoke.mjs" verify-receipt

if sh "$deploy_dir/release.sh" "$tested_image" wrong-revision; then
  echo 'The release accepted an incorrect revision.' >&2
  exit 1
fi
curl --fail --silent --show-error "$APP_ORIGIN/api/healthz" | grep -F "\"commit\":\"$second_commit\""
node "$root/tests/dispatch/release-smoke.mjs" verify-receipt

sh "$deploy_dir/release.sh" --rollback
curl --fail --silent --show-error "$APP_ORIGIN/api/healthz" | grep -F "\"commit\":\"$tested_commit\""
node "$root/tests/dispatch/release-smoke.mjs" verify-receipt

node "$root/tests/dispatch/release-smoke.mjs" alert-resolved
compose stop app
node "$root/tests/dispatch/release-smoke.mjs" alert-firing
sh "$deploy_dir/release.sh" "$tested_image" "$tested_commit"
node "$root/tests/dispatch/release-smoke.mjs" alert-resolved
node "$root/tests/dispatch/release-smoke.mjs" verify-receipt
curl --fail --silent --show-error -u "admin:$GRAFANA_PASSWORD" \
  http://127.0.0.1:13000/api/dashboards/uid/ordertrail-health | grep -q 'OrderTrail service health'
echo 'The OrderTrail release, rollback, receipt persistence, alert and dashboard checks passed.'
