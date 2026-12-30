# OrderTrail cloud release

The main-branch workflow runs the order, PostgreSQL, dispatch and application image checks. It saves the image that passed, publishes it to GHCR under the commit SHA, and uses the resulting digest for deployment. A VM deployment is enabled by the repository variable `ORDERTRAIL_VM_ENABLED=true`. Its job uses the `ordertrail-production` environment, restricted to `main`.

## Prepare the Linux VM

1. Install Docker Engine with Compose and make it available to the dedicated SSH deployment account. Use a VM that can run Linux x86-64 containers, with reachable SSH and a TLS reverse proxy to `127.0.0.1:6180`. The release stack binds its app, Prometheus and Grafana on loopback and keeps the PostgreSQL port within the Compose network.
2. Create `~/ordertrail/ops/deploy/.env` for the deployment account using [.env.example](.env.example). Give the file mode 600. Set the public HTTPS origin, PostgreSQL configuration and Grafana password. URL-encode the password in `DATABASE_URL` when it contains reserved URL characters.
3. Install the shared application runtime at the host path in `ORDERTRAIL_RUNTIME_DIR`. Its files and dependencies must be readable by the container’s Node user. The directory needs `index.mjs` with the [runtime contract](../../docs/release-readiness.md#verify-the-application-image) and an idempotent `migrate.mjs` that exits nonzero on failure. The release job mounts that directory read-only. Use compatible migrations so the previous app image can still use the database. Store the current and previous runtime configuration with release records.
4. Give the deployment account read access to the GHCR package if it is private. Set environment variables `ORDERTRAIL_SSH_HOST`, `ORDERTRAIL_SSH_USER`, and `ORDERTRAIL_PUBLIC_ORIGIN` in GitHub. Add the dedicated SSH private key as `ORDERTRAIL_SSH_KEY` and the VM host-key entry verified with the provider as `ORDERTRAIL_SSH_KNOWN_HOSTS` under environment secrets. Enable `ORDERTRAIL_VM_ENABLED` at repository level after the VM and runtime are ready.
5. Merge a reviewed release PR into `main`, or run Integration checks manually from `main` to release that revision again. Capture the run URL, image digest and public `/api/healthz` result.

## Monitor and roll back

The release stack probes the real app at `/api/healthz`. Prometheus evaluates `OrderTrailHealthCheckFailed` and `OrderTrailProbeUnavailable`. The Grafana dashboard displays probe availability and latency. Open the monitoring ports through SSH forwarding. These rules report through Prometheus and Grafana. External notifications require an Alertmanager receiver.

From `~/ordertrail/ops/deploy` on the VM, load the active digest for direct Compose commands.

```sh
read -r ORDERTRAIL_IMAGE deployed_commit < .state/releases
export ORDERTRAIL_IMAGE
docker compose stop app
# Capture the firing alert in Prometheus before restoring the service.
docker compose up -d --wait --no-deps app
# Capture the resolved alert and the public readiness response.
sh ./release.sh --rollback
```

The release state records the current and previous verified images. A candidate that fails readiness restores the last healthy image. A manual rollback uses the previous digest and skips migrations. After each action, record the health commit and check the same order and delivery receipt in the app. Keep both images accessible in GHCR.

The application and schema rollbacks are separate operations. Before a migration that needs a database backup, use the current deployment configuration and store a protected copy off the VM.

```sh
umask 077
docker compose exec -T db sh -ec 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "ordertrail-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

Verify the archive with `pg_restore --list` and rehearse restoration into an isolated PostgreSQL 16 instance. After restoring, verify the app with a sample order and its receipt before considering recovery complete.
