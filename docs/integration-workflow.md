# OrderTrail integration workflow

Use `integration` to combine and test the app. Keep ongoing work in each member’s feature branch. Release a tested version by opening a reviewed pull request from `integration` into `main`.

| Owner | Feature branch | Next deliverable |
|---|---|---|
| Muhammad Haisam | `feat/customer-orders` | Connect the existing order input validation to customer and staff authentication, order creation, customer-scoped reads and sales confirmation. Confirm the order and order-item schema with Usman. |
| Usman Ahmed | `feat/production` | Set up Compose and PostgreSQL, coordinate the shared migrations, and deliver a production test that records accepted units against a confirmed order item. |
| Qossain Awais | `feat/loading-dispatch` | Connect the tested dispatch service to authenticated routes and the manifest screen. Coordinate callbacks for timeline events, the same order-item lock with production, and the release pipeline. |

## Before working

In the existing clone, check `git status`, then run `git fetch origin`. If you already have your feature branch locally, switch to it and merge `origin/integration` before starting the next change. Commit or intentionally set aside any local edits first. If your branch is new to that clone, use `git switch --track origin/<your-branch>`. Keep your existing commits when resolving conflicts. Use the [shared API contract](API_CONTRACT.md) and [dispatch integration notes](dispatch-integration.md).

## Review and merge

1. Implement and test one complete change on your feature branch. Update your own section of the root [TEAM_PROGRESS.md](../TEAM_PROGRESS.md) in the same commit.
2. Push the feature branch to GitHub. Open or update a PR with **base `integration`** and **compare your feature branch**. Include the test commands and results, plus any API or migration changes the other modules need.
3. A teammate reviews the files and CI. Address review findings on the same feature branch. Merge the feature PR into `integration` when its checks pass and a teammate has reviewed it.
4. After the combined 100-chair flow runs end to end, open a release PR with **base `main`** and **compare `integration`**. Verify the full app, review the diff and check CI before merging. Use a merge commit when preserving the original feature commits is needed.

## Current test coverage

`Integration checks` runs the order input validation tests and the dispatch suite against PostgreSQL 16. The initial integrated code contains the two tested backend pieces. The shared API, production workflow, web application and Compose still need to be connected before the app can run from order submission to dispatch.

```bash
node --test apps/api/src/orders/order-input.test.mjs
npm ci --prefix tests/dispatch --ignore-scripts
npm test --prefix tests/dispatch
```

Set `ORDERTRAIL_TEST_DATABASE_URL` to a disposable PostgreSQL database for the local dispatch integration tests. The GitHub Actions job supplies its own PostgreSQL container. See the [dispatch test setup](dispatch-integration.md#run-the-dispatch-checks).
