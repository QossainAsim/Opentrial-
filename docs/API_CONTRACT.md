# OrderTrail API contract

Use `/api` as the same-origin prefix. This is the planned contract shared by all three modules. Review changes in one PR before updating the backend, frontend, fixtures and tests that use them.

## Common conventions

- Database IDs are UUIDs. JSON uses `camelCase`, whole units and strings for IDs. Individual positive quantities fit in a PostgreSQL `integer` (1 to 2,147,483,647). Use `YYYY-MM-DD` for business dates and ISO 8601 UTC timestamps for events.
- Sign in with a server-issued session cookie. Use `HttpOnly` and `Secure` on the HTTPS demo deployment, with same-origin requests and server-side role checks. Check request origin for browser writes. Keep demo credentials out of the repository.
- Include `Idempotency-Key` on business writes. Reusing a key with the same payload returns the prior status and result. Reusing it with a changed payload returns `409`. Generate one key per intended action and reuse it when retrying an uncertain request. Session creation and logout are excluded from this contract.
- Use `400` for malformed JSON, `401` for missing or expired login, `403` for a role that cannot perform an action, `404` for a missing resource or an order belonging to another customer, `422` for invalid fields, and `409` for a business conflict such as a sealed manifest or insufficient ready units.
- Errors use `{"error":{"code":"INSUFFICIENT_READY_QTY","message":"Only 10 units are ready to load.","details":{"readyToLoad":10}}}`. `details` is optional. Form errors may use `details.fields` keyed by field name.
- List endpoints return `{"items":[...]}`. Reuse the same fields in list, detail and mutation responses. All timelines are newest first, with a consistent event ID tie-breaker.

## Auth and order endpoints

| Method and URL | Allowed caller | Request and result |
|---|---|---|
| `POST /api/auth/login` | Anyone | `{email,password}`. Returns `{user:{id,role,displayName,customerId}}` and sets a session cookie. `customerId` is null for staff. |
| `GET /api/auth/me` | Signed-in user | Returns the same `{user}` object. |
| `POST /api/auth/logout` | Signed-in user | Invalidates the session. Returns `204`. |
| `GET /api/products` | Signed-in user | Returns items with `id`, `sku` and `name`. |
| `GET /api/customers` | Sales | Returns items with `id` and `name` for the order form. |
| `GET /api/orders` | Signed-in user | Returns order summaries. A customer sees only their own. `?status=confirmed` is available for the staff queue. |
| `POST /api/orders` | Customer or sales | Accepts `reference`, `promisedDate` and `items` containing `productId` and `orderedQty`. Sales supplies `customerId`. For a customer session, infer the customer and reject a different supplied ID. Returns `201` and the created order. |
| `POST /api/orders/{orderId}/confirm` | Sales | Empty JSON object. Confirms a submitted order and writes the timeline event. Returns the updated order. |
| `GET /api/orders/{orderId}` | Staff or owning customer | Returns the order with item progress. Staff can see operational fields. Customers see approved public fields only. |
| `GET /api/orders/{orderId}/timeline` | Staff or owning customer | Returns events with `id`, `type`, `occurredAt` and `message`. Include actor details only in staff views. Customer access filters events to public visibility. |

Order fields include `id`, `reference`, `customerId`, `customerName`, `status`, `promisedDate`, `confirmedAt` and `items`. Confirmation status is `submitted` or `confirmed`. Each order item includes its `id`, `productId`, `sku`, `productName` and the progress fields below. Order summary progress is the sum across its items.

```json
{
  "orderedQty": 100,
  "toProduce": 40,
  "readyToLoad": 10,
  "loaded": 0,
  "dispatched": 50
}
```

Use `ORDER_SUBMITTED` and `ORDER_CONFIRMED` as the customer-visible order events. Return `409` for new confirmation requests on an already confirmed order.

## Production endpoints

| Method and URL | Allowed caller | Request and result |
|---|---|---|
| `GET /api/batches?orderItemId={id}` | Production | Returns batches for the order item. |
| `POST /api/batches` | Production | `{orderItemId,lineCode,targetQty}`. `lineCode` is `LINE-A` or `LINE-B`. Requires a confirmed order item and sufficient planning capacity. Returns `201` and the new batch. |
| `POST /api/batches/{batchId}/start` | Production | Empty JSON object. Starts a planned batch. Return `409` if the line already has a running batch. |
| `POST /api/batches/{batchId}/output` | Production | `{acceptedQty,rejectedQty}`. Requires a running batch and a positive combined amount within the remaining target. Returns `{batch,progress}` and closes the batch once the target is processed. |

Batch fields include `id`, `orderItemId`, `lineCode`, `status`, `targetQty`, `acceptedQty` and `rejectedQty`. Status values are `planned`, `running` and `closed`. Publish one customer-visible `OUTPUT_ACCEPTED` event when accepted quantity is positive. Keep rejected quantities and operator details in staff events. A successfully repeated request key writes neither a second output row nor a second event.

## Loading and dispatch endpoints

Qossain owns these endpoints. Haisam uses the order and timeline read endpoints to show dispatch progress to customers. Usman supplies accepted output through the production contract.

| Method and URL | Allowed caller | Request and result |
|---|---|---|
| `GET /api/shipments?orderId={id}` | Dispatch | Returns shipments and their manifest items for the order. |
| `POST /api/shipments` | Dispatch | `{orderId,truckCode,destination}`. Requires a confirmed order. Returns `201` and a shipment in `open` state. |
| `PUT /api/shipments/{shipmentId}/items` | Dispatch | `{items:[{orderItemId,quantity}]}` replaces the open manifest. Each quantity is positive. An empty list removes all allocations. Returns the shipment with its updated manifest. |
| `POST /api/shipments/{shipmentId}/transition` | Dispatch | `{action}` with `seal`, `dispatch` or `cancel`. Enforces allowed transitions and returns the updated shipment. |
| `POST /api/shipments/{shipmentId}/delivery` | Dispatch | `{receiverName,notes?,items:[{orderItemId,deliveredQty,damagedQty,missingQty}]}`. Requires a departed shipment and an exact per-line count balance. Returns the shipment with its immutable receipt. |

Shipment status values are `open`, `sealed`, `dispatched` and `cancelled`. Manifests can be edited only while `open`. Delivery receipt outcome is `delivered` or `delivery_exception`; recording a receipt does not change shipment status or stock progress. Use `SHIPMENT_DISPATCHED` and `SHIPMENT_DELIVERY_RECORDED` for customer-visible events. A public receipt event includes the shipment reference, timestamp, outcome and aggregate delivered/damaged/missing quantities. Keep the receiver name, note and per-item details staff-only. A duplicate receipt with a new key returns `409`.

## Cross-module test fixture

Create test data in a separate PostgreSQL database. Seed a sales user, a production user, a dispatch user, and two distinct customer accounts. Seed one catalogue item with SKU `CHR-01`. Create orders with the API during integration tests.

1. Customer A submits 100 chairs. Customer B cannot open that order. Production cannot create a batch before confirmation.
2. Sales confirms the order. Production starts a batch and records 60 accepted units. Replaying the same output request keeps 60 units available.
3. Dispatch attempts to allocate 65 and gets `409`. In a separate test fixture, submit conflicting allocations for two trucks against the same stock and show the committed total never exceeds 60.
4. Dispatch loads 50, seals the load and marks it dispatched. Customer A sees 40 to produce, 10 ready to load, 0 loaded and 50 dispatched. The timeline displays one departure.
5. Produce the remaining 40 and dispatch a second shipment of 50. The order shows zero remaining in the first three stages and 100 dispatched.

The deployment smoke check calls `GET /api/healthz` and expects `{status:"ok",commit:"<commit SHA>"}`. Set `RELEASE_COMMIT` to the revision packaged in the image. The endpoint returns 503 if PostgreSQL is unavailable, the database check times out, or dispatch’s required tables are missing. The response is never cached. Prometheus metrics use a separate, restricted endpoint.
