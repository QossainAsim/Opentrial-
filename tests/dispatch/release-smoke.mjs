import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { deliveryPhoto, deliveryUpload, signedDeliverySlip } from './delivery-files.mjs';

const mode = process.argv[2];
const origin = process.env.APP_ORIGIN;
const prometheus = 'http://127.0.0.1:19090';

if (mode === 'alert-firing' || mode === 'alert-resolved') {
  const expectFiring = mode === 'alert-firing';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const alerts = await getPrometheus('/api/v1/alerts');
    const firing = alerts.alerts.some((alert) => alert.labels.alertname === 'OrderTrailHealthCheckFailed' &&
      alert.state === 'firing');
    const { result } = await getPrometheus('/api/v1/query?query=probe_success%7Bjob%3D%22app-health%22%7D');
    if (firing === expectFiring && result[0]?.value[1] === (expectFiring ? '0' : '1')) {
      console.log(`OrderTrail alert ${expectFiring ? 'fired' : 'resolved'}.`);
      process.exit(0);
    }
    await setTimeout(2000);
  }
  assert.fail(`The OrderTrail health probe did not reach ${mode}.`);
}

assert.ok(['record-receipt', 'verify-receipt'].includes(mode));
const buyer = await login('buyer-a@example.test', 'DEMO_CUSTOMER_A_PASSWORD', 'customer');
const dispatch = await login('dispatch@example.test', 'DEMO_DISPATCH_PASSWORD', 'dispatch');
const reference = 'Rollback rehearsal order';
const truckCode = 'TRK-ROLLBACK';

if (mode === 'record-receipt') {
  const home = await fetch(origin, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  assert.equal(home.headers.get('location'), '/signin');
  for (const path of ['/signin', '/customer', '/sales', '/dispatch']) {
    assert.equal((await fetch(origin + path, { signal: AbortSignal.timeout(5000) })).status, 200);
  }

  const sales = await login('sales@example.test', 'DEMO_SALES_PASSWORD', 'sales');
  const { items: products } = await appRequest('/api/products', 200, buyer);
  const chair = products.find(({ sku }) => sku === 'CHR-01');
  const promisedDate = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10);
  const order = await appRequest('/api/orders', 201, buyer, 'POST', 'submit', {
    reference, promisedDate, items: [{ productId: chair.id, orderedQty: 100 }],
  });
  const orderId = order.id;
  const orderItemId = order.items[0].id;
  assert.equal(order.status, 'submitted');
  const confirmed = await appRequest(`/api/orders/${orderId}/confirm`, 200, sales, 'POST', 'confirm', {});
  assert.equal(confirmed.status, 'confirmed');
  await seedAcceptedOutput(orderItemId);

  const { id } = await appRequest('/api/shipments', 201, dispatch, 'POST', 'truck', {
    orderId, truckCode, destination: 'Release rehearsal dock',
  });
  const shipment = `/api/shipments/${id}`;
  await appRequest(`${shipment}/items`, 409, dispatch, 'PUT', 'load', { items: [{ orderItemId, quantity: 65 }] });
  await appRequest(`${shipment}/items`, 200, dispatch, 'PUT', 'load', { items: [{ orderItemId, quantity: 50 }] });
  await appRequest(`${shipment}/transition`, 200, dispatch, 'POST', 'seal', { action: 'seal' });
  await appRequest(`${shipment}/transition`, 200, dispatch, 'POST', 'dispatch', { action: 'dispatch' });
  const receipt = {
    receiverName: 'Rehearsal clerk',
    items: [{ orderItemId, deliveredQty: 48, damagedQty: 2, missingQty: 0 }],
  };
  await appRequest(`${shipment}/delivery`, 200, dispatch, 'POST', 'receipt', deliveryUpload(receipt));
}

const queue = await appRequest('/api/orders?status=confirmed', 200, dispatch);
const { id: orderId } = queue.items.find((order) => order.reference === reference);
const shipments = await appRequest(`/api/shipments?orderId=${orderId}`, 200, dispatch);
const shipment = shipments.items.find((item) => item.truckCode === truckCode);
assert.equal(shipment.status, 'dispatched');
assert.equal(shipment.deliveryReceipt.outcome, 'delivery_exception');
assert.deepEqual(shipment.deliveryReceipt.attachments, ['photo', 'signed-slip']);
for (const [kind, content] of [['photo', deliveryPhoto], ['signed-slip', signedDeliverySlip]]) {
  const path = `/api/shipments/${shipment.id}/delivery/evidence/${kind}`;
  await appRequest(path, 403, buyer);
  const response = await fetch(origin + path, { headers: { Cookie: dispatch }, signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);
}
const [receiptItem] = shipment.deliveryReceipt.items;
assert.deepEqual([receiptItem.deliveredQty, receiptItem.damagedQty, receiptItem.missingQty], [48, 2, 0]);
const trackedOrder = await appRequest(`/api/orders/${orderId}`, 200, buyer);
const { toProduce, readyToLoad, loaded, dispatched } = trackedOrder.items[0];
assert.deepEqual([toProduce, readyToLoad, loaded, dispatched], [40, 10, 0, 50]);
const timeline = await appRequest(`/api/orders/${orderId}/timeline`, 200, buyer);
assert.deepEqual(timeline.items.map(({ type }) => type), [
  'SHIPMENT_DELIVERY_RECORDED', 'SHIPMENT_DISPATCHED', 'ORDER_CONFIRMED', 'ORDER_SUBMITTED',
]);
assert.doesNotMatch(JSON.stringify(timeline), /Rehearsal clerk|actorId|attachments|signed-slip/);
const otherBuyer = await login('buyer-b@example.test', 'DEMO_CUSTOMER_B_PASSWORD', 'customer');
await appRequest(`/api/orders/${orderId}`, 404, otherBuyer);
console.log('Verified real sign-in, customer privacy, and the intact order, receipt and attachments.');

async function login(email, passwordVariable, role) {
  const password = process.env[passwordVariable];
  assert.ok(password, `Missing ${passwordVariable}`);
  const response = await fetch(origin + '/api/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.role, role);
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  return cookie.split(';')[0];
}

async function appRequest(path, status, cookie, method = 'GET', key, body) {
  const headers = { Cookie: cookie };
  if (body) {
    headers.Origin = origin;
    if (!(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = `release-test-${key}`;
  }
  const response = await fetch(origin + path, {
    method, headers, body: body instanceof FormData ? body : JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

async function seedAcceptedOutput(orderItemId) {
  assert.ok(process.env.ORDERTRAIL_TEST_DATABASE_URL, 'Use a disposable test database.');
  const pool = new pg.Pool({ connectionString: process.env.ORDERTRAIL_TEST_DATABASE_URL });
  try {
    // Usman's production endpoint will replace this fixture when available.
    await pool.query(`
      WITH batch AS (
        INSERT INTO production_batches (id, order_item_id) VALUES ($1, $2) RETURNING id
      )
      INSERT INTO production_output (batch_id, accepted_qty) SELECT id, 60 FROM batch
    `, [randomUUID(), orderItemId]);
  } finally {
    await pool.end();
  }
}

async function getPrometheus(path) {
  const response = await fetch(prometheus + path, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return (await response.json()).data;
}
