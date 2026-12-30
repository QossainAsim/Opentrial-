# Release and monitoring rehearsal

This stack exercises the release procedure with a small health service. It uses its own Compose project and database volume. It can run while the shared application server and production workflows are under development.

## Run locally on a Linux VM

Install Docker Engine with Compose, Node.js 24, curl and `flock`. Copy `.env.example` to `.env` and replace both example passwords. Keep this file out of Git. Export the variables from `.env` into your shell, then run:

```sh
set -a
. ./ops/rehearsal/.env
set +a
docker build -t ordertrail-rehearsal:v1 ops/rehearsal
docker tag ordertrail-rehearsal:v1 ordertrail-rehearsal:v2
export REHEARSAL_IMAGE=ordertrail-rehearsal:v1 RELEASE_VERSION=v1
docker compose -f ops/rehearsal/compose.yaml up -d --wait
sh ops/rehearsal/release.sh ordertrail-rehearsal:v1 v1
sh ops/rehearsal/release.sh ordertrail-rehearsal:v2 v2
sh ops/rehearsal/rollback.sh
```

The script waits for the new container and checks `/healthz` for the expected version. A failed release attempts to restore the previously healthy image. The last two successful image references are stored locally in `ops/rehearsal/.state`. Keep image tags available on the VM. The script serializes releases with `flock` and does not alter database volumes.

Open Grafana at `http://127.0.0.1:13000` on the VM using the credentials in your local `.env`. Prometheus is at `http://127.0.0.1:19090`. On a remote VM, use an SSH port forward to access these loopback-only ports. The provisioned dashboard shows endpoint availability and response duration. The Prometheus alerts page shows firing rules. Notification delivery requires an Alertmanager or another notification integration.

To simulate an outage, run `docker compose -f ops/rehearsal/compose.yaml stop app`. Wait for the `OrderTrailHealthCheckFailed` alert to fire, then run the release command again and confirm the alert resolves. Avoid `docker compose down --volumes` when the rehearsal database contains data you want to keep.

## GitHub Actions

The release-rehearsal workflow runs on a pull request into `integration` that changes the rehearsal files. It builds two versioned images, creates a database marker, deploys both versions, rolls back, verifies that the marker remains, simulates an outage and recovery, and checks the Grafana dashboard. The workflow deletes its own ephemeral CI volumes at the end.

After those checks pass on a push to `integration`, the workflow publishes the rehearsal health-service image to `ghcr.io/<owner>/ordertrail-release-rehearsal:<commit-sha>`. Package visibility and registry authentication are controlled in GitHub Packages.

## Connecting the real application

The shared application serves `GET /api/healthz`. It returns `{ "status": "ok", "commit": "<commit SHA>" }` when PostgreSQL is reachable and the tables required by dispatch exist. Set `RELEASE_COMMIT` to the packaged revision and configure the app’s PostgreSQL pool with a finite connection timeout. When shipping the real application, point the deployment smoke check and Prometheus probe at `/api/healthz` on the deployed service. The rehearsal stack uses its own `/healthz` endpoint and image.

Before deploying a real release, add a tested database backup and migration policy. Keep migrations compatible with the previous image for a code rollback. A database rollback or restore needs its own rehearsed procedure because replacing an image does not undo schema changes.
