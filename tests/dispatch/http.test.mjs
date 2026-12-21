import assert from 'node:assert/strict';
import test from 'node:test';
import { createDispatchHandler } from '../../apps/api/src/dispatch/http.mjs';
import { DispatchError } from '../../apps/api/src/dispatch/rules.mjs';

const actor = { id: 'dispatch-user', role: 'dispatch' };
const base = 'https://ordertrail.example';

function post(path, body, headers = {}) {
  return new Request(base + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'test-key', ...headers },
  });
}

test('dispatch routes use the verified actor and reject unauthorized writes before the service runs', async () => {
  const input = { orderId: 'order-1', actorId: 'ignored-client-id' };
  const call = (user, headers) => handler(post('/api/shipments', input, headers), user);
  const writes = [];
  const handler = createDispatchHandler({ open: (...args) => { writes.push(args); return { id: 'load-1' }; } });
  assert.equal((await call(null)).status, 401);
  assert.equal((await call({ id: 'other', role: 'customer' })).status, 403);
  assert.equal((await call(actor, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await call(actor, { 'Idempotency-Key': '' })).status, 422);
  assert.equal(writes.length, 0);
  const result = await call(actor);
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), { id: 'load-1' });
  assert.deepEqual(writes, [[actor.id, input, 'test-key']]);
});

test('dispatch routes preserve service errors, route methods and list response shape', async () => {
  const handler = createDispatchHandler({
    list: async (orderId) => [{ orderId }],
    transition: async () => { throw new DispatchError(409, 'EMPTY_MANIFEST', 'Add an item.'); },
  });
  const list = await handler(new Request(base + '/api/shipments?orderId=one'), actor);
  assert.deepEqual(await list.json(), { items: [{ orderId: 'one' }] });
  const error = await handler(post('/api/shipments/one/transition', { action: 'seal' }), actor);
  assert.equal(error.status, 409);
  assert.deepEqual(await error.json(), { error: { code: 'EMPTY_MANIFEST', message: 'Add an item.' } });
  const method = await handler(new Request(base + '/api/shipments/one/items', { method: 'POST' }), actor);
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'PUT');
  assert.equal(await handler(new Request(base + '/api/orders'), actor), null);
});

test('delivery receipt route enforces the dispatch session and forwards the request key', async () => {
  const writes = [];
  const handler = createDispatchHandler({ recordDelivery: (...args) => {
    writes.push(args);
    return { id: 'load-1', deliveryReceipt: { outcome: 'delivered' } };
  } });
  const request = post('/api/shipments/00000000-0000-4000-8000-000000000001/delivery', {
    receiverName: 'Dock', items: [],
  }, { 'Idempotency-Key': 'receipt-key' });
  assert.equal((await handler(request, null)).status, 401);
  assert.equal((await handler(post('/api/shipments/00000000-0000-4000-8000-000000000001/delivery', {}),
    { id: 'customer-user', role: 'customer' })).status, 403);
  assert.equal(writes.length, 0);
  const result = await handler(request, actor);
  assert.equal(result.status, 200);
  assert.deepEqual(writes[0], [actor.id, '00000000-0000-4000-8000-000000000001',
    { receiverName: 'Dock', items: [] }, 'receipt-key']);
});
