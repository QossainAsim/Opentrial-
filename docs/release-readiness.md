# CSC-341 release readiness

OrderTrail’s proposal identifies **Category B, Multi-Container Application**, with **Excellence** as the planned tier. This review uses the Project Proposal, Architecture and Delivery Plan, and the grading summary in the team handoff. The course catalogue itself was absent from the workspace. Confirm instructor-specific submission details and the viva slot in Google Classroom.

| Assessment area | Evidence in the project | Work required for the submission |
|---|---|---|
| Functionality, 40% | Order intake and confirmation are tested with an in-memory repository. PostgreSQL tests exercise dispatch reservations, concurrent loading, cancellation, receipt replay and customer tracking for a seeded order. | Connect verified sessions, the persistent order repository and the production workflow. Demonstrate one real 100-chair order from submission and confirmation through accepted output, both trucks, receipts and customer tracking. Show that a pipeline run automatically deploys a healthy build. |
| Tool integration, 25% | GitHub Actions checks order and dispatch code against its test adapters and runs PostgreSQL in Compose. The application Dockerfile packages React and the shared Node API. The application image check uses a temporary Compose database and fixture sessions. The separate release rehearsal exercises image tags, availability alerts, a Grafana dashboard and rollback. | Publish the tested OrderTrail image to GHCR from a reviewed `main` release, run shared migrations and deploy automatically to a public-cloud Linux VM. Attach live health, logs, availability and API-error metrics, an alert and recovery, and a rollback that preserves sample order data. Document database backup and restore. |
| Documentation, 10% | The README and handoff cover the stack, API contract, architecture, integration workflow and dispatch checks. | Document the full stack startup, shared migrations and seed procedure once available. Submit the 2–4 page report with the architecture, pipeline evidence and current AI disclosure. |
| Presentation and viva, 15% | The 100-chair scenario and deployment rehearsal are documented and repeatable with fixtures. | Rehearse with all three teammates. Show the app workflow, a visible change progressing through CI to the VM, the live alert and a rollback. |
| Teamwork, 10% | The integration history contains teammate feature PRs and CI runs. At the 30 December check, PR #11 was open with passing prior checks and zero reviews. | Record meaningful contributions and reviews from all three teammates. Enforce the required checks and reviews on `integration` and `main`. Verify any branch protection in the repository settings. |

## Release gates

1. Wire Haisam’s verified sessions and persistent orders and Usman’s shared migrations, production writes and seed data. Run the full 100-chair flow from new order submission. Show 40 to produce, 10 ready, 0 loaded and 50 dispatched after the first truck. Show 100 dispatched after the second.
2. Run the full app and PostgreSQL in Compose with persistent data. The existing architecture plan describes separate web and API services. The current Dockerfile delivers the same-origin web and API together alongside PostgreSQL. Confirm this packaging with the team before using it for the submission.
3. Require the reviewed feature PRs and checks before the release PR. Publish a commit-tagged OrderTrail image, deploy it to the VM from `main`, and verify `GET /api/healthz` returns the deployed commit.
4. Point monitoring at the deployed app. Record dashboard data, trigger and resolve an outage alert, then roll back to the previous healthy tag and verify that the sample order and receipts survive.

See the [cloud release runbook](../ops/deploy/README.md) for the VM and registry setup, and the [viva report](viva-report.md) for the evidence to collect. The `integration` and `main` branch protections require the four integration checks and an approving review. The `ordertrail-production` environment accepts deployments from `main`.

## Verify the application image

The following commands use the disposable CI fixture on loopback. Run them from the repository root with Docker Compose and Node.js 24.

```sh
npm ci --prefix tests/dispatch --ignore-scripts
docker compose --env-file .env.example -p ordertrail-app-check -f compose.yaml -f tests/dispatch/compose.smoke.yaml up --build --wait --wait-timeout 90
node tests/dispatch/container-smoke.mjs
docker compose --env-file .env.example -p ordertrail-app-check -f compose.yaml -f tests/dispatch/compose.smoke.yaml down --volumes
```

The check loads the built frontend and a tracking page, verifies an anonymous request receives 401, and reads a seeded order through the API using a fixture session. It rejects a shipment write from another origin and opens a shipment from the configured origin. It verifies the revision on the same readiness endpoint intended for deployment. The runner mounts the fixture from `tests/dispatch` for this check. The image itself contains the app, web build and versioned SQL.

For the real deployment, set `APP_ORIGIN` to the public HTTP(S) origin and `ORDERTRAIL_RUNTIME_MODULE` to an absolute path to the shared runtime module. It must export `createRuntime()` providing `pool`, `orderRepository`, `appendOrderEvent`, `readSession` and an async `close()` for the runtime resources. Integrate authentication and production routes in the app handler as those modules land. The integrated runtime and its dependencies must be supplied by the app release. Apply the shared migrations before expecting readiness, and set the image’s `RELEASE_COMMIT` build argument to the commit being deployed.
