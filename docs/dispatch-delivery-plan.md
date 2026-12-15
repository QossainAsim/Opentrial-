# Qossain Awais — Dispatch and release plan

The branch is `feat/loading-dispatch` in [Opentrial-](https://github.com/QossainAsim/Opentrial-). Own shipments, stock allocation, truck manifests, dispatch and the release pipeline. Integrate with Haisam’s confirmed orders and Usman’s accepted production output.

| Milestone | Target | Evidence |
|---|---|---|
| Days 1–3 | Dispatch schema, quantity rules, transactions and tests. Agree on the shared table and event contracts. | Trying to load 65 of 60 units fails with no partial write. |
| Days 4–7 | Hook the dispatch HTTP routes into shared auth and idempotency. Connect the manifest editor and shipment board. | A dispatch user opens a load, edits it and seals it through the browser. |
| Days 8–12 | Connect customer shipment updates and the 100-chair scenario. Exercise two trucks competing for the same stock. | Valid partial shipment, cancelled allocation release and real PostgreSQL concurrency evidence. |
| Days 13–16 | Connect release jobs, VM deployment and commit-version health checks. Add Prometheus and Grafana. | A merge automatically deploys. The dashboard reports an outage and recovery. |
| Days 17–20+ | Rehearse rollback, verify order data, document setup and demo the full workflow with Haisam and Usman. | Passing checks, a rehearsed viva and the final architecture report. |

The team requested **50 commits per person per day**, or **150 per team day**. Twenty days at that rate would total **3,000 commits**. This is an aspirational activity target. Record actual authored work in `TEAM_PROGRESS.md`. A finished migration, tested workflow change or verified runbook update is a work commit. Keep related changes together and use the working milestones above to judge completion.

The first pipeline skeleton is due on **15 December 2026**. Confirm the presentation slot in Google Classroom. If the team is assigned **22 December 2026**, prioritize the tested order-to-dispatch flow and live deployment before that date. A 20-day plan starting 13 December reaches **1 January 2027** on day 20, leaving rehearsal time if the team presents on **5 January 2027**.
