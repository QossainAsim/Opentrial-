# OrderTrail semester project report

CSC-341 DevOps and Cloud Computing Foundations, Fall 2026

Category B · Multi-Container Application · Planned tier Excellence

Qossain Awais (F2024-0778), Muhammad Haisam (F2024-0779), and Usman Ahmed (F2024-0893)

## Problem and design

OrderTrail gives a manufacturer one record of an order from customer submission through confirmation, production, loading and delivery. A customer sees progress and their own order’s public events. Factory and dispatch staff see the operational records for their roles. An order can use multiple production batches and ship across multiple trucks.

```mermaid
flowchart LR
    Browser --> App[React and Node API]
    App --> DB[(PostgreSQL)]
    GH[GitHub Actions] --> Registry[GHCR]
    Registry --> App
    Probe[Blackbox exporter] --> App
    Prom[Prometheus] --> Probe
    Grafana --> Prom
```

The deployment design puts the React build and Node API in one same-origin application image and runs PostgreSQL as a separate Compose service. A shipment reserves stock while open or sealed. The departure transition moves the units to dispatched. PostgreSQL locks prevent concurrent trucks from reserving the same stock. The shipment change and audit event commit together. Delivery receipts capture delivered, damaged and missing quantities. Request replay uses idempotency keys to preserve one result per successful write.

## Team contributions

| Member | Application responsibility | DevOps responsibility |
|---|---|---|
| Haisam | Customer portal, sales confirmation and tracking | Order workflow checks and frontend build |
| Usman | Production queue, batches and accepted or rejected output | Shared migrations, seeds and PostgreSQL Compose |
| Qossain | Allocation, manifests, dispatch and delivery receipts | Release, monitoring, rollback and readiness verification |

Feature pull requests target `integration`. A release pull request promotes `integration` into `main`. Both branches require one approving review and the customer order, Compose database, dispatch and application image checks.

## Delivery and operations

GitHub Actions runs order and tracking tests, executes the dispatch suite against PostgreSQL 16 and builds the OrderTrail image. The application image job validates web routes, readiness, authorization and a dispatch write with fixture sessions. The release rehearsal exercises the same deployment commands with the app and verifies a delivery receipt through revision changes.

The `main` workflow promotes the tested image to GHCR using its commit tag and records the immutable digest. The VM job applies migrations, starts the app by digest and compares public readiness with the released commit. Prometheus probes the deployed app, and Grafana presents availability and latency. The rollback script restores the previous verified image while retaining the PostgreSQL volume.

## Demo and evidence record

Use one new 100-chair order for the viva. Confirm the order and record 60 accepted chairs. Attempt to load 65 and show the rejection. Dispatch 50 and check that the customer sees 40 to produce, 10 ready, 0 loaded and 50 dispatched. Record the receipt, produce the remaining 40, and dispatch the final 50.

| Evidence | Status to carry into the viva |
|---|---|
| GitHub feature PR and checks | [PR #11](https://github.com/QossainAsim/Opentrial-/pull/11) and its connected CI runs |
| Real 100-chair flow | Pending coordinated runtime, order and production integration |
| Automatic release | Pending reviewed `main` run, GHCR digest and public VM readiness capture |
| Monitoring and recovery | Use the application CI rehearsal for fixture evidence. Capture the cloud dashboard and firing and resolved alert after deployment. |
| Rollback | Capture the restored cloud commit and the same order and receipt before and after the rollback |
| Team viva | Confirm the presentation slot and rehearse each member’s role and pipeline explanation |

## AI assistance

OpenAI Codex assisted with project planning and documentation, dispatch and receipt code, release automation, monitoring, test execution and preparing this report. Each member should verify the disclosure reflects their work and be ready to explain the code and operational decisions they present.
