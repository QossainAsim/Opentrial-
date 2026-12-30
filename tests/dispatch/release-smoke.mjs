import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';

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
const queue = await appRequest('/api/orders?status=confirmed', 200);
const orderId = queue.items[0].id;
const order = await appRequest(`/api/orders/${orderId}`, 200);
const orderItemId = order.items[0].id;
const truckCode = 'TRK-ROLLBACK';

if (mode === 'record-receipt') {
  const { id } = await appRequest('/api/shipments', 201, 'POST', 'truck', {
    orderId, truckCode, destination: 'Release rehearsal dock',
  });
  const shipment = `/api/shipments/${id}`;
  await appRequest(`${shipment}/items`, 200, 'PUT', 'load', { items: [{ orderItemId, quantity: 50 }] });
  await appRequest(`${shipment}/transition`, 200, 'POST', 'seal', { action: 'seal' });
  await appRequest(`${shipment}/transition`, 200, 'POST', 'dispatch', { action: 'dispatch' });
  await appRequest(`${shipment}/delivery`, 200, 'POST', 'receipt', {
    receiverName: 'Rehearsal clerk',
    items: [{ orderItemId, deliveredQty: 48, damagedQty: 2, missingQty: 0 }],
  });
}

const shipments = await appRequest(`/api/shipments?orderId=${orderId}`, 200);
const shipment = shipments.items.find((item) => item.truckCode === truckCode);
assert.equal(shipment.status, 'dispatched');
assert.equal(shipment.deliveryReceipt.outcome, 'delivery_exception');
const [receiptItem] = shipment.deliveryReceipt.items;
assert.deepEqual([receiptItem.deliveredQty, receiptItem.damagedQty, receiptItem.missingQty], [48, 2, 0]);
const trackedOrder = await appRequest(`/api/orders/${orderId}`, 200);
assert.equal(trackedOrder.items[0].dispatched, 50);
console.log('The order and its delivery receipt are intact.');

async function appRequest(path, status, method = 'GET', key, body) {
  const headers = { Cookie: 'session=container-smoke' };
  if (body) {
    headers.Origin = origin;
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = `release-test-${key}`;
  }
  const response = await fetch(origin + path, {
    method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

async function getPrometheus(path) {
  const response = await fetch(prometheus + path, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return (await response.json()).data;
}
