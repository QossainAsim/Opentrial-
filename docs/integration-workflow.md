# OrderTrail integration workflow

Use `integration` to combine and test the app. Keep ongoing work in each member’s feature branch. Release a tested version by opening a reviewed pull request from `integration` into `main`.

| Owner | Feature branch | Next deliverable |
|---|---|---|
| Muhammad Haisam | `feat/customer-orders` | Connect the existing order input validation to customer and staff authentication, order creation, customer-scoped reads and sales confirmation. Confirm the order and order-item schema with Usman. |
| Usman Ahmed | `feat/production` | Set up Compose and PostgreSQL, coordinate the shared migrations, and deliver a production test that records accepted units against a confirmed order item. |
| Qossain Awais | `feat/loading-dispatch` | Connect the shared Fetch handler to the real session reader and production-backed database. Coordinate the timeline event writer and the order-item lock with production. |

## Before working

In the existing clone, check `git status`, then run `git fetch origin`. If you already have your feature branch locally, switch to it and merge `origin/integration` before starting the next change. Commit or intentionally set aside any local edits first. If your branch is new to that clone, use `git switch --track origin/<your-branch>`. Keep your existing commits when resolving conflicts. Use the [shared API contract](API_CONTRACT.md) and [dispatch integration notes](dispatch-integration.md).

## Review and merge

1. Implement and test one complete change on your feature branch. Update your own section of the root [TEAM_PROGRESS.md](../TEAM_PROGRESS.md) in the same commit.
2. Push the feature branch to GitHub. Open or update a PR with **base `integration`** and **compare your feature branch**. Include the test commands and results, plus any API or migration changes the other modules need.
3. A teammate reviews the files and CI. Address review findings on the same feature branch. Merge the feature PR into `integration` when its checks pass and a teammate has reviewed it.
4. After the combined 100-chair flow runs end to end, open a release PR with **base `main`** and **compare `integration`**. Verify the full app, review the diff and check CI before merging. Use a merge commit when preserving the original feature commits is needed.

## Current test coverage

`Integration checks` tests order submission, the Compose database, the React build, and dispatch and customer tracking on the shared Fetch handler with PostgreSQL 16. The preview uses a seeded order and fixture sessions. The full app still needs real sessions, the order write repository, and the production workflow connected to the same database.

```bash
node --test apps/api/src/orders/*.test.mjs
npm ci --prefix apps/web
npm run build --prefix apps/web
npm ci --prefix tests/dispatch --ignore-scripts
npm test --prefix tests/dispatch
```

Set `ORDERTRAIL_TEST_DATABASE_URL` to a disposable PostgreSQL database for the local dispatch integration tests. The GitHub Actions job supplies its own PostgreSQL container. See the [dispatch test setup](dispatch-integration.md#run-the-dispatch-checks).

## First shared 100-chair run

Haisam provides the real session reader and order repository, including confirmed-order lists and per-item progress. Usman applies the shared migrations, seeds `CHR-01` and the demo roles, and provides a production batch that records accepted output under the order-item lock. Qossain plugs these into the [shared application handler](dispatch-integration.md). Keep the order ID from the submission response and use it through all three modules.

On `integration`, submit 100 chairs as Customer A, confirm as sales, record 60 accepted units as production, then reject a 65-unit load and dispatch a corrected 50-unit load. Check the customer progress is **40 to produce, 10 ready, 0 on truck and 50 dispatched**. Repeat departure with the same request key and verify the timeline still has one departure event. After the remaining 40 are produced, dispatch the final 50 and confirm the order shows 100 dispatched.
