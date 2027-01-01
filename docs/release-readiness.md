# CSC-341 release readiness

OrderTrail’s proposal identifies **Category B, Multi-Container Application**, with **Excellence** as the planned tier. This review uses the Project Proposal, Architecture and Delivery Plan, and the grading summary in the team handoff. The course catalogue itself was absent from the workspace. Confirm instructor-specific submission details and the viva slot in Google Classroom.

| Assessment area | Evidence in the project | Work required for the submission |
|---|---|---|
| Functionality, 40% | The combined branch checks verified sessions, PostgreSQL order intake, sales confirmation, dispatch and private tracking with a newly submitted order. The rehearsal seeds accepted production output. PostgreSQL tests also exercise concurrent loading, cancellation and receipt replay. | Connect the production workflow and demonstrate one 100-chair order from submission and confirmation through production output, both trucks, receipts and customer tracking. Show that a pipeline run automatically deploys a healthy build. |
| Tool integration, 25% | GitHub Actions checks order and dispatch code against its test adapters and runs PostgreSQL in Compose. The application Dockerfile packages React and the shared Node API. The application image check uses a temporary Compose database and fixture sessions. The separate release rehearsal exercises image tags, availability alerts, a Grafana dashboard and rollback. | Publish the tested OrderTrail image to GHCR from a reviewed `main` release, run shared migrations and deploy automatically to a public-cloud Linux VM. Attach live health, logs, availability and API-error metrics, an alert and recovery, and a rollback that preserves sample order data. Document database backup and restore. |
| Documentation, 10% | The README and handoff cover the stack, API contract, architecture, integration workflow and dispatch checks. | Document the full stack startup, shared migrations and seed procedure once available. Submit the 2–4 page report with the architecture, pipeline evidence and current AI disclosure. |
| Presentation and viva, 15% | The 100-chair scenario and deployment rehearsal are documented and repeatable with fixtures. | Rehearse with all three teammates. Show the app workflow, a visible change progressing through CI to the VM, the live alert and a rollback. |
| Teamwork, 10% | The integration history contains teammate feature PRs and CI runs. At the 30 December check, PR #11 was open with passing prior checks and zero reviews. | Record meaningful contributions and reviews from all three teammates. Enforce the required checks and reviews on `integration` and `main`. Verify any branch protection in the repository settings. |

## Merge sequence

The two source PRs remain open for review. PR #11 adds the application image job required by branch protection. PR #12’s current checks pass, and its branch needs the application image workflow from PR #11. Resolve the shared `apps/web/src/main.jsx` change by keeping Haisam’s customer, sales and tracking route selection alongside the dispatch desk. The `feat/qossain-runtime-integration` branch combines both heads for verification. After the source PRs land, bring the shared runtime changes into `integration` through a follow-up PR.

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

The deployment image includes verified sessions, the PostgreSQL order repository and the migration runner. The VM uses `APP_ORIGIN` and `DATABASE_URL` from the deployment configuration. Readiness checks both the order/dispatch and authentication tables. The release rehearsal starts with a disposable database, signs in with newly provisioned test accounts, submits and confirms an order, adds fixture production output, and checks real customer and dispatch access across rollback. The `ORDERTRAIL_RUNTIME_MODULE` override supports the earlier isolated dispatch preview.
