import assert from 'node:assert/strict';

const origin = process.env.SMOKE_ORIGIN ?? 'http://127.0.0.1:6180';
const commit = process.env.RELEASE_COMMIT ?? 'development';
const read = (path, options) => fetch(origin + path, { signal: AbortSignal.timeout(5000), ...options });

const health = await read('/api/healthz');
assert.equal(health.status, 200);
assert.deepEqual(await health.json(), { status: 'ok', commit });

const page = await read('/');
assert.equal(page.status, 200);
const script = /src="(\/assets\/[^" ]+\.js)"/.exec(await page.text())?.[1];
assert.ok(script, 'The page references the built frontend.');
assert.equal((await read(script)).status, 200);

const queuePath = '/api/orders?status=confirmed';
assert.equal((await read(queuePath)).status, 401);
const queue = await read(queuePath, { headers: { Cookie: 'session=container-smoke' } });
assert.equal(queue.status, 200);
const { items: [order] } = await queue.json();
assert.equal(order.reference, 'ORD-0100');

const trackingPage = await read(`/track/${order.id}`);
assert.equal(trackingPage.status, 200);

const openShipment = (requestOrigin) => read('/api/shipments', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Cookie: 'session=container-smoke',
    'Idempotency-Key': 'container-smoke-open',
    Origin: requestOrigin,
  },
  body: JSON.stringify({ orderId: order.id, truckCode: 'TRK-001', destination: 'Demo receiving dock' }),
});
assert.equal((await openShipment('https://other.example')).status, 403);
const shipment = await openShipment(origin);
assert.equal(shipment.status, 201);
assert.equal((await shipment.json()).status, 'open');

console.log(`OrderTrail image ${commit} served both web routes, verified readiness, read the order queue and opened a shipment.`);
