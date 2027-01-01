# OrderTrail

OrderTrail is a CSC-341 semester project for tracking manufacturing orders from customer request to production, truck loading, and dispatch. A single order can ship on more than one truck.

Dispatch records proof of delivery with per-product delivered, damaged and
missing quantities, receiver details, an optional delivery photo and signed
slip, and a customer-safe timeline summary. See the
[delivery feature plan](docs/proof-of-delivery-plan.md).

## Team workspaces

| Workspace | Owner | Starting branch |
|---|---|---|
| Customer orders and tracking | Muhammad Haisam | `feat/customer-orders` |
| Production and output recording | Usman Ahmed | `feat/production` |
| Loading, dispatch, and deployment | Qossain Awais | `feat/loading-dispatch` |

Work on your feature branch and open PRs into `integration`. Use a reviewed PR from `integration` into `main` after the combined app passes its checks. Record your work in your section of [TEAM_PROGRESS.md](TEAM_PROGRESS.md). Start with the [integration workflow](docs/integration-workflow.md) and the [shared API contract](docs/API_CONTRACT.md).

See [release readiness](docs/release-readiness.md) for the CSC-341 requirements, remaining release work and the application image check.
