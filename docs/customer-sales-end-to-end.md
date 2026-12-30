# Customer and sales integration

## What works now

- A PostgreSQL-backed login verifies salted password hashes and issues an opaque, hashed, expiring server-side session. Roles and customer ownership come from the session, not browser-supplied IDs.
- Customer intake uses the catalogue, validates quantities, persists orders and records public activity in a transaction. Sales can create orders for a selected customer and confirm submitted orders. Retries retain the exact idempotency key and payload.
- `/customer` and `/sales` show the respective workspaces. `/track/:id` displays actual order line progress and customer-visible timeline. Another customer receives 404. Logout revokes the server session.
- Base SQL migrations provide the customer, product, order, event, and production/dispatch dependency tables; `030`–`050` are the team's existing dispatch/idempotency/receipt migrations. Production quantity entry still belongs to production's module.
- New CI workflow runs API and frontend tests, builds React, and uses a disposable PostgreSQL 16 service. Tests create separate schema names and drop only their test schemas.

## Run locally (new disposable database only)

Requirements: Node 24, npm, Docker Compose, PostgreSQL 16. Start a separate Compose project with a fresh unused volume; do not use a production or shared team database.

```bash
export POSTGRES_USER=ordertrail_demo POSTGRES_DB=ordertrail_demo POSTGRES_PORT=55437
export POSTGRES_PASSWORD="$(openssl rand -hex 20)"
docker compose -p ordertrail-customer-demo up -d --wait db
export DATABASE_URL="postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@127.0.0.1:$POSTGRES_PORT/$POSTGRES_DB"
npm ci --prefix apps/api --ignore-scripts
npm ci --prefix apps/web --ignore-scripts
npm --prefix apps/web run build
npm --prefix apps/api run migrate
```

Provision four explicit local demo users with unique generated passwords (not committed). Keep these in the current private shell for testing; do not share the passwords publicly or use a production database.

```bash
export DEMO_CUSTOMER_A_PASSWORD="$(openssl rand -hex 18)"
export DEMO_CUSTOMER_B_PASSWORD="$(openssl rand -hex 18)"
export DEMO_SALES_PASSWORD="$(openssl rand -hex 18)"
export DEMO_DISPATCH_PASSWORD="$(openssl rand -hex 18)"
ORDERTRAIL_PROVISION_DISPOSABLE=yes npm --prefix apps/api run provision-demo
export APP_ORIGIN=http://127.0.0.1:3000 ORDERTRAIL_LOCAL_HTTP=1
npm --prefix apps/api run customer-sales
```

Open http://127.0.0.1:3000/signin. Emails: `buyer-a@example.test`, `buyer-b@example.test`, `sales@example.test`, `dispatch@example.test`. The corresponding passwords are the four private environment variables. Session cookies omit Secure **only** for explicit loopback local mode; deploy with HTTPS and never publish test credentials.

## Demonstration / verification

1. Sign in as buyer A; select Oak Chair, enter 100 units, a reference and promised date. Submit. Verify the order appears as Submitted with 100 to produce. Open tracking; copy the order link.
2. Sign out and sign in as sales. Open the submitted queue. Confirm once, verify it leaves the pending queue. Sign out and return as buyer A. Tracking shows Confirmed and a confirmation event.
3. Sign in as buyer B. Their list excludes buyer A's order. Opening the copied tracking link gives a generic not-found response. Sign out and confirm the previous cookie no longer authorizes any request.
4. Run automated tests on the disposable database (not a deployment DB):

```bash
export ORDERTRAIL_TEST_DATABASE_URL="$DATABASE_URL"
npm --prefix apps/api test
node --test apps/web/src/orders/*.test.mjs apps/web/src/customer-sales/*.test.mjs
npm --prefix apps/web run build
```

The PostgreSQL repository regression also exercises an isolated production fixture with 60 accepted units, rejects allocation of 65, dispatches 50, and checks 40 to produce / 10 ready / 0 loaded / 50 dispatched. This is not a completed production module; the accepted quantities are seeded test data.

## Shared application / PR #11

The local server consumes the same `pool`, `orderRepository`, `appendOrderEvent`, `readSession`, `close` interface used by PR #11's runtime contract. The production release pipeline, image and rollback scripts remain owned by Qossain. After merging PR #11, keep the customer-aware `apps/web/src/main.jsx` route selection (it preserves the tracking and dispatch entrypoints). In the shared `createOrderTrailApp`:

- Accept the optional `handleAuth` runtime member. When it exists, construct `createCustomerSalesRoutes({ handleAuth, readSession, orderRepository })` from `./customer-sales/routes.mjs`, and try this handler before the order/dispatch route fallback. Fixtures without an auth handler retain their existing dispatch/track smoke behavior.
- Serve the built index for `/signin`, `/customer`, `/sales` and `/dispatch`, in addition to `/` and `/track/:id`. The `/track` API calls always require a verified server session, including direct reloads.
- Install `apps/api`'s pinned `pg` dependency in the shared image and include the built-in `./customer-sales/runtime.mjs` as a versioned runtime (or version-pin the external module alongside the image). Configure `DATABASE_URL`, `APP_ORIGIN` and HTTPS. Extend `/api/healthz` to check `users`, `auth_sessions`, `customers`, and `products` as well as the dispatch dependencies. Run the customer/sales CI test and deployment smoke against the released image.

**Pending team work:** reconcile the foundational SQL with Usman's production migrations, connect the actual production screen and events, merge both PRs and complete shared production deployment/rollback smoke; require proxy/distributed login throttling before exposing publicly. The local stack does not change release files or deploy to the VM. Review the migration history before applying it to any existing database.

## PR #11 review (head a5ce3d2)

Integration and rehearsal checks green; publish/deploy jobs skipped on PR. Good shared-app/dispatch foundation. Hold production release until the real runtime, auth/order schema and scoped workflow tests are wired into the image, and the external runtime is version-pinned with rollback. The new local customer-sales runtime is ready for the shared-server handoff above.
