import assert from 'node:assert/strict';
import test from 'node:test';
import { orderId } from './demo-fixture.mjs';
import { startDispatchPreview } from './preview-server.mjs';

const databaseUrl = process.env.ORDERTRAIL_TEST_DATABASE_URL;

test('the served manifest API dispatches 50 chairs and refreshes order quantities', {
  skip: !databaseUrl && 'Set ORDERTRAIL_TEST_DATABASE_URL to run the preview checks.',
}, async (t) => {
  const preview = await startDispatchPreview({ databaseUrl });
  t.after(() => preview.close());
  const read = (path) => fetch(preview.url + path);
  const write = (method, path, key, body) => fetch(preview.url + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, Origin: preview.url },
    body: JSON.stringify(body),
  });
  assert.match(await (await read('/')).text(), /Dispatch desk/);
  const queue = await (await read('/api/orders?status=confirmed')).json();
  assert.equal(queue.items[0].id, orderId);
  const order = await (await read(`/api/orders/${orderId}`)).json();
  const item = order.items[0];
  assert.equal(item.readyToLoad, 60);
  const open = await write('POST', '/api/shipments', 'open', { orderId, truckCode: 'TRK-042', destination: 'Northline dock' });
  assert.equal(open.status, 201);
  const { id } = await open.json();
  const shipment = `/api/shipments/${id}`;
  const load = (quantity) => write('PUT', `${shipment}/items`, 'manifest', { items: [{ orderItemId: item.id, quantity }] });
  assert.equal((await load(65)).status, 409);
  assert.equal((await load(50)).status, 200);
  assert.equal((await write('POST', `${shipment}/transition`, 'seal', { action: 'seal' })).status, 200);
  assert.equal((await write('POST', `${shipment}/transition`, 'depart', { action: 'dispatch' })).status, 200);
  const { items } = await (await read(`/api/orders/${orderId}`)).json();
  assert.deepEqual([items[0].toProduce, items[0].readyToLoad, items[0].loaded, items[0].dispatched], [40, 10, 0, 50]);
  const shipments = await (await read(`/api/shipments?orderId=${orderId}`)).json();
  assert.equal(shipments.items[0].status, 'dispatched');
});
