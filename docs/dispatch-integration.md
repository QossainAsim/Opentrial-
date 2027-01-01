# Dispatch service integration

The shared Fetch handler lives in `apps/api/src/app.mjs`. Create it with `createOrderTrailApp({ pool, orderRepository, appendOrderEvent, readSession, appOrigin })` and pass it a Fetch `Request`. It serves the built dispatch desk at `/`, customer tracking at `/track/{orderId}`, and both modules under `/api` on the same origin. Mount authentication and production routes before this handler’s fallback when those modules are ready. Supply the deployment’s public origin and resolve the actor from the verified server session in `readSession(request)`. Keep the main server’s exception handler around the Fetch adapter.

The adapter requires `Idempotency-Key` for writes and the service stores successful response bodies in `040_idempotency.sql`. The actor, action and key form the scope. A PostgreSQL transaction lock serializes duplicate requests. A replay with a different payload returns 409. The mutation, event and saved response commit together. Other modules may use the same table with distinct action names and a compatible locking protocol.

| Service method | Intended route |
|---|---|
| `list(orderId)` | `GET /api/shipments?orderId={id}` |
| `open(actorId, { orderId, truckCode, destination })` | `POST /api/shipments` |
| `replaceManifest(actorId, shipmentId, items)` | `PUT /api/shipments/{shipmentId}/items` |
| `transition(actorId, shipmentId, action)` | `POST /api/shipments/{shipmentId}/transition` |
| `recordDelivery(actorId, shipmentId, { receiverName, notes, items })` | `POST /api/shipments/{shipmentId}/delivery` |
| `getDeliveryEvidence(shipmentId, kind)` | `GET /api/shipments/{shipmentId}/delivery/evidence/{kind}` |

The delivery write requires one nonnegative delivered/damaged/missing breakdown
for every manifest line. Those counts must equal the departed quantity on that
line. The first successful receipt is immutable; retries with the same
idempotency key return the saved result. It writes the receipt and both public
summary and staff detail timeline events in the same transaction. It does not
change shipment stock totals. Apply `050_delivery_receipts.sql` after the
dispatch and idempotency migrations.

Apply `060_delivery_evidence.sql` to enable delivery photo and signed-slip
downloads. The multipart receipt request accepts one `photo` and one
`signed-slip` alongside the `receipt` JSON part, with a 3 MB limit per file.
Files, receipt and replay record commit together. Downloads require a verified
dispatch session. See the [receipt plan](proof-of-delivery-plan.md).

The dispatch migration depends on `orders(id, status)` and `order_items(id, order_id)`. Availability reads `production_batches(id, order_item_id)` and `production_output(batch_id, accepted_qty)`. Confirm the final migration names and run order with Usman. When adjusting accepted output, production must take the same order-item lock before writing, in the same transaction. Dispatch locks its shipment first, then all affected order items in ascending ID order. [PostgreSQL row-level locks](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS)

The event writer receives the existing transaction client and `{ orderId, actorId, type, visibility, details }`. Use that client for the event insert so a shipment and its timeline change commit together. Filter public event fields at the API boundary. Public departure events carry the shipment reference, quantities and departure time. Keep truck code and destination on the staff response.

## Run the dispatch checks

```powershell
npm ci --prefix apps/web
npm run build --prefix apps/web
npm ci --prefix tests/dispatch
$env:ORDERTRAIL_TEST_DATABASE_URL = 'postgresql://ordertrail_test:your_local_password@localhost:5432/ordertrail_test'
npm test --prefix tests/dispatch
```

Use a PostgreSQL test database and a test user with permission to create a disposable schema. Every integration test creates its own schema and drops that specific schema afterwards. Without `ORDERTRAIL_TEST_DATABASE_URL`, the rule tests run and the PostgreSQL cases report as skipped.

The integration workflow runs the same checks with a PostgreSQL 16 service. The fixture dispatches 50 of 60 accepted chairs and records 48 delivered and two damaged with both attachments. It verifies receipt replay, dispatch-only downloads and customer timeline privacy. It then adds 40 accepted chairs and dispatches the final 50, leaving 100 dispatched and zero units in earlier stages.

## Preview the manifest screen

With the built web bundle and test database above, run `npm run preview --prefix tests/dispatch` and open `http://127.0.0.1:6173`. It creates a fresh schema, seeds a confirmed 100-chair order with 60 accepted units, and binds to loopback. The preview uses a fixed dispatch actor. The test supplies separate fixture sessions to verify customer access. A deployed app needs the real session reader, order repository, and production endpoints.

The web app uses Haisam’s `GET /api/orders?status=confirmed` and `GET /api/orders/{orderId}` for the order picker and current stock totals. `GET /api/shipments` provides loads. Each write uses the shipment HTTP API with an idempotency key. Host the web bundle and API on the same origin. Stop the preview to remove its temporary schema.
