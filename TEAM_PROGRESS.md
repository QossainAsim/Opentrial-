# OrderTrail team progress

Keep this file at the root of the shared GitHub repository as `TEAM_PROGRESS.md`. It is the team’s record of what was built, what passed, and what needs attention before the viva.

For each meaningful work commit, add or update a row in your section and include the file in the same commit. Push your branch so teammates can see the update in GitHub. Add the PR link when it is available. Use the open PR’s **Files changed** and **Commits** tabs to follow current work. The copy on `integration` shows work merged for testing. `main` shows released work.

Use `In progress`, `Ready for review`, `Blocked`, or `Merged`. In the verification column, give the test name and result or describe the check still pending. Update only your own section unless a teammate asks you to resolve a conflict together. Count actual commits in your daily summary. Keep passwords, tokens, and real customer information out of the log.

## Qossain Awais

**Owns** loading, stock allocation, truck manifests, dispatch, deployment, monitoring and rollback.

| Date | Task and what changed | Status | Verification or blocker | PR or branch |
|---|---|---|---|---|
| 2026-12-13 | Set the 20-day dispatch, release and viva milestones. | Ready for review | Checked ownership and the presentation dates against the handoff. | `feat/loading-dispatch` |
| 2026-12-13 | Added the shipment and manifest migration plus lifecycle and quantity rules. | Ready for review | Dispatch rule tests pass. | `feat/loading-dispatch` |
| 2026-12-13 | Implemented transactional manifests, partial dispatch, cancellation and audit events. | Ready for review | Six checks pass against PostgreSQL 16, including a two-truck lock race. | `feat/loading-dispatch` |
| 2026-12-13 | Wired the dispatch suite into GitHub Actions with a PostgreSQL service. | Ready for review | Local suite passed. Hosted run starts on push. | `feat/loading-dispatch` |
| 2026-12-13 | Moved the database port lookup into the GitHub Actions test step. | Ready for review | [Hosted PostgreSQL checks passed.](https://github.com/QossainAsim/Opentrial-/actions/runs/49097479379) | `feat/loading-dispatch` |
| 2026-12-13 | Enforced text actions for shipment transitions. | Ready for review | Regression test rejects array input and preserves the empty-manifest check. | `feat/loading-dispatch` |
| 2026-12-14 | Joined the customer-order validation and loading-dispatch branches in `integration`. Added shared checks and a guide for future feature PRs. | Ready for review | Six local unit checks passed. GitHub Actions also runs the PostgreSQL dispatch suite. | `integration` |
| 2026-12-15 | Reviewed the production Compose setup and added a hosted database health and SQL check. | Merged | Compose reached healthy status and answered a SQL query on GitHub Actions. | PR #1 |
| 2026-12-15 | Aligned the submission event with public timeline visibility and checked quantities fit PostgreSQL integers. | Merged | All ten order tests passed. | PR #2 |
| 2026-12-15 | Added the dispatch HTTP adapter and PostgreSQL request replay handling. | Ready for review | Nine dispatch checks passed with PostgreSQL 16, including concurrent replay and rollback. | `feat/loading-dispatch` |
| 2026-12-15 | Exercised a truck departure through the HTTP adapter backed by PostgreSQL. | Ready for review | Ten dispatch checks passed. The HTTP test rejects over-allocation and replays a departure without a second event. | `feat/loading-dispatch` |
| 2026-12-15 | Connected the React dispatch desk to the shipment API and added an isolated PostgreSQL preview. | Ready for review | Eleven tests and a desktop/mobile browser run passed. After a 50-chair departure, the order showed 40 to produce, 10 ready, 0 on truck, and 50 dispatched. | `feat/loading-dispatch` |
| Release rehearsal | Added versioned rehearsal images, deployment and rollback scripts, a persistent test database, Prometheus alerts, and a provisioned Grafana dashboard. | In progress | GitHub Actions exercises the stack in an isolated Compose project. | `feat/loading-dispatch` |
| Release rehearsal | Corrected the registry package name after the first image publication failed. | Ready for review | The repository name ends with a hyphen, which is invalid inside an image path. | `feat/loading-dispatch` |
| 2026-12-16 | Reviewed the customer order workflow and added its tracking API checks to CI. | Ready for review | All 26 order and tracking checks passed locally. | `feat/customer-orders` |
| 2026-12-21 | Planned and implemented proof of delivery with per-item discrepancy counts, an immutable PostgreSQL receipt, idempotent API, and customer-safe timeline summary. | Merged | Frontend build, PostgreSQL dispatch suite, Compose database, and customer-order CI passed. | PR #9 |
| 2026-12-26 | Reviewed the order submission retry, connected dispatch and order tracking to the shared app handler, and added a receipt handoff check. | Ready for review | The web build and all 15 dispatch checks passed with a disposable PostgreSQL 16 instance, including receipt replay, customer quantities, and timeline access for a seeded order. | PR #10 and `feat/qossain-shared-app` |
| 2026-12-28 | Finished the receipt form, added the deployment health check, and exercised the two-truck dispatch workflow. | Ready for review | The web build, 32 order checks, 16 dispatch checks, and Chrome keyboard submission passed. The seeded PostgreSQL preview finished with 100 dispatched. | PR #11 |
| 2026-12-30 | Packaged the shared application in Docker, added a Compose smoke job and documented the CSC-341 release gaps. | Ready for review | Web build, 32 order checks, 16 dispatch checks and HTTP startup against disposable PostgreSQL 16 passed locally. The application image check runs on GitHub Actions. | PR #11 |
| 2026-12-30 | Added the tested-image promotion workflow, VM release configuration, app monitoring, rollback rehearsal and viva report. Required PR checks and review on both protected branches. | Ready for review | All 16 dispatch checks passed. A seeded order and receipt survived an app restart against PostgreSQL 16. GitHub branch and deployment environment rules were verified. The live VM is pending. | PR #11 |
| 2027-01-01 | Joined PRs #11 and #12 in an isolated branch, resolved the frontend entry point and packaged real sessions, orders and migrations in the release image. | Ready for review | [Customer and sales CI](https://github.com/QossainAsim/Opentrial-/actions/runs/53167610088) and the [application rollback rehearsal](https://github.com/QossainAsim/Opentrial-/actions/runs/53167610089/job/164642121073) passed at `678d5ff`. The rehearsal uses real sign-in and orders with seeded production output. | `feat/qossain-runtime-integration` |
| 2027-01-01 | Added delivery photos and signed-slip uploads to saved receipts, with dispatch-only downloads. | Ready for review | Web build, 17 dispatch, 35 API and 21 web checks passed. Chrome verified the mobile layout and submitted both files. The [hosted rehearsal](https://github.com/QossainAsim/Opentrial-/actions/runs/53179244940/job/164678914633) verified both files after rollback. | `feat/qossain-runtime-integration` |

**Daily summary.** 2026-12-13. Six work commits. Next step is wiring authenticated HTTP routes and the manifest UI to the shared app.

**Daily summary template.** `YYYY-MM-DD — __ meaningful commits authored. Next step or blocker: __.`

## Muhammad Haisam

**Owns** customer and sales workspaces, order confirmation, customer tracking, web image and PR checks.

| Date | Task and what changed | Status | Verification or blocker | PR or branch |
|---|---|---|---|---|
| 2026-12-13 | Sandbox: added order input validation and unit tests | Ready for review | 4 unit tests passed. API, auth and PostgreSQL integration pending. | feat/customer-orders |
| 2026-12-14 | Sandbox: added order submission and retry handling behind a transaction interface | Ready for review | 10 tests passed with an in-memory test adapter. HTTP and PostgreSQL integration pending. | feat/customer-orders |
| 2026-12-15 | Sandbox: added sales confirmation and customer-scoped order/timeline reads | Ready for review | 16 order tests passed, including the 100-chair flow and customer B 404, using a transaction test adapter. HTTP and PostgreSQL wiring pending. | feat/customer-orders |
| 2026-12-16 | Sandbox: added HTTP handlers for order submission, confirmation, detail and timeline | Ready for review | 19 tests passed using verified-session fixtures and an in-memory transaction adapter. Shared gateway and PostgreSQL wiring remain pending. | feat/customer-orders |
| 2026-12-17 | Sandbox: added scoped order summaries and the confirmed dispatch queue filter | Ready for review | 22 tests pass with fixture sessions and memory-backed order data. Shared session and PostgreSQL list adapter still need wiring. | feat/customer-orders |
| 2026-12-18 | Sandbox: added responsive React customer tracking with per-product progress and a public timeline. | Ready for review | 26 tests passed; Chromium desktop and mobile fixture checks passed. Shared route, live session and PostgreSQL verification pending. | feat/customer-orders |
| 2026-12-21 | Sandbox: preserve the original submission when a lost response is retried after sales confirms. | Ready for review | 32 order and tracking tests and the web build pass. Tests use fixture sessions and in-memory transactions; live login and PostgreSQL wiring pending. | feat/customer-orders |
| 2026-12-30 | Add the session-scoped customer order-history client, progress classification and filters. | Ready for review | 38 order and tracking tests pass, including 6 new history tests with fixture responses. | `feat/customer-orders` |
| 2026-12-30 | Add order-history cards, reference search, status filters and tracking refresh controls. | Ready for review | 38 tests, shared-entry web build and fixture DOM interaction checks pass. Live database and device verification remain pending. | `feat/customer-orders` |
| 2026-12-30 | Add migrations and a PostgreSQL repository for order submissions, confirmation, catalogue and scoped tracking. | Ready for review | Real PostgreSQL 16 transaction, concurrent replay, rollback and dispatch progress tests pass. | `feat/customer-orders` |
| 2026-12-30 | Add database-backed authentication, hashed sessions, sign-in and role authorization. | Ready for review | 7 auth unit tests plus real PostgreSQL login/logout and ownership checks pass. | `feat/customer-orders` |
| 2026-12-30 | Wire customer and sales React workspaces to the authenticated HTTP runtime and add integration CI. | Ready for review | Real PostgreSQL HTTP test, React DOM workflow and web build pass. [Run and handoff guide](docs/customer-sales-end-to-end.md). Team shared release still pending. | `feat/customer-orders` |

**Daily summary template.** `YYYY-MM-DD — __ meaningful commits authored. Next step or blocker: __.`

## Usman Ahmed

**Owns** production planning, batches, output recording, PostgreSQL migrations, demo data, Compose and production tests.

| Date | Task and what changed | Status | Verification or blocker | PR or branch |
|---|---|---|---|---|
| 2026-12-14 | Added PostgreSQL Compose service, named volume, health check and .env.example. | In progress | `docker compose ps` shows db healthy. | `feat/production` |

**Daily summary template.** `YYYY-MM-DD — __ meaningful commits authored. Next step or blocker: __.`
