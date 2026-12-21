#!/bin/sh
set -eu
cd "$(dirname "$0")"
export REHEARSAL_IMAGE=ordertrail-rehearsal:v1 RELEASE_VERSION=v1
export GRAFANA_PASSWORD=rehearsal-only REHEARSAL_DB_PASSWORD=rehearsal-only
export COMPOSE_PROJECT_NAME=ordertrail-release-check

cleanup() {
  docker compose down --volumes --remove-orphans
}
trap cleanup EXIT

docker build -t ordertrail-rehearsal:v1 .
docker tag ordertrail-rehearsal:v1 ordertrail-rehearsal:v2
docker compose up -d --wait --wait-timeout 90
sh ./release.sh ordertrail-rehearsal:v1 v1
printf '%s\n' "CREATE TABLE rehearsal_marker (value text NOT NULL); INSERT INTO rehearsal_marker VALUES ('retained');" | docker compose exec -T db sh -ec 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1'
sh ./release.sh ordertrail-rehearsal:v2 v2
sh ./rollback.sh
curl --fail --silent --show-error http://127.0.0.1:18080/healthz | grep '"commit":"v1"'
docker compose exec -T db sh -ec 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT value FROM rehearsal_marker"' | grep '^retained$'

docker compose stop app
python3 - <<'PY'
import json
import time
import urllib.request

url = 'http://127.0.0.1:19090/api/v1/alerts'
for attempt in range(30):
    try:
        with urllib.request.urlopen(url, timeout=3) as response:
            alerts = json.load(response)['data']['alerts']
        if any(alert['labels']['alertname'] == 'OrderTrailHealthCheckFailed' and alert['state'] == 'firing' for alert in alerts):
            break
    except OSError:
        pass
    time.sleep(2)
else:
    raise SystemExit('The application-down alert did not fire.')
PY
sh ./release.sh ordertrail-rehearsal:v1 v1
python3 - <<'PY'
import json
import time
import urllib.request

for attempt in range(30):
    with urllib.request.urlopen('http://127.0.0.1:19090/api/v1/alerts', timeout=3) as response:
        alerts = json.load(response)['data']['alerts']
    if not any(alert['labels']['alertname'] == 'OrderTrailHealthCheckFailed' and alert['state'] == 'firing' for alert in alerts):
        with urllib.request.urlopen('http://127.0.0.1:19090/api/v1/query?query=probe_success%7Bjob%3D%22app-health%22%7D', timeout=3) as probe_response:
            result = json.load(probe_response)['data']['result']
        if result and result[0]['value'][1] == '1':
            break
    time.sleep(2)
else:
    raise SystemExit('The application-down alert did not resolve.')
PY
curl --fail --silent --show-error -u admin:rehearsal-only http://127.0.0.1:13000/api/dashboards/uid/ordertrail-health | grep 'OrderTrail service health'
echo 'Release, rollback, database persistence, alert and dashboard checks passed.'
