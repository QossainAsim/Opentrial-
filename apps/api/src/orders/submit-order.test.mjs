import assert from 'node:assert/strict';
import { test } from 'node:test';
import { submitOrder } from './submit-order.mjs';

const customerId = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000002';
const chair = '00000000-0000-4000-8000-000000000003';
const table = '00000000-0000-4000-8000-000000000004';
const actor = { id: 'user-1', role: 'customer', customerId };
const input = { reference: '100 chairs', promisedDate: '2027-01-03', items: [{ productId: chair, orderedQty: 100 }] };

// Transactional in-memory adapter for the service contract, not a database test.
function fixture() {
  let state = { orders: [], events: [], replies: new Map() };
  let tail = Promise.resolve();
  const f = { get state() { return state; }, breakEvent: false };
  const repository = {
    withIdempotency(scope, callback) {
      const request = tail.then(async () => {
        const draft = structuredClone(state);
        const id = JSON.stringify(scope);
        const tx = {
          existingProductIds: async ids => ids.filter(id => [chair, table].includes(id)),
          customerExists: async id => [customerId, otherId].includes(id),
          async insertSubmittedOrder(body) {
            const row = { ...body, id: 'order-' + (draft.orders.length + 1), status: 'submitted' };
            draft.orders.push(row);
            return row;
          },
          async appendEvent(event) {
            if (f.breakEvent) throw new Error('event insert failed');
            draft.events.push(event);
          },
          async saveReply(reply) { draft.replies.set(id, reply); },
        };
        const response = await callback(tx, draft.replies.get(id));
        if (response.status === 201) state = draft;
        return response;
      });
      tail = request.catch(() => {});
      return request;
    },
  };
  return Object.assign(f, { submit: overrides => submitOrder({ actor, input, key: 'first', repository, ...overrides }) });
}

test('submits 100 chairs and records one customer-visible event', async () => {
  const f = fixture();
  const result = await f.submit();
  assert.equal(result.status, 201);
  assert.equal(result.body.customerId, customerId);
  assert.equal(result.body.items[0].orderedQty, 100);
  assert.deepEqual(f.state.events, [
    { orderId: result.body.id, actorId: actor.id, type: 'ORDER_SUBMITTED', visibility: 'customer' },
  ]);
});

test('concurrent retries return the original order without duplicate writes', async () => {
  const f = fixture();
  const items = [...input.items, { productId: table, orderedQty: 5 }];
  const [a, b] = await Promise.all([
    f.submit({ input: { ...input, items } }),
    f.submit({ input: { ...input, customerId, items: [...items].reverse() } }),
  ]);
  assert.deepEqual(a, b);
  assert.equal(f.state.orders.length, 1);
  assert.equal(f.state.events.length, 1);
});

test('reusing a key with changed payload returns 409; another actor can use that key', async () => {
  const f = fixture();
  await f.submit();
  assert.equal((await f.submit({ input: { ...input, reference: 'changed' } })).status, 409);
  assert.equal((await f.submit({ actor: { ...actor, id: 'user-2', customerId: otherId } })).status, 201);
  assert.equal(f.state.orders.length, 2);
});

test('role and customer checks happen before writes; sales needs a customer', async () => {
  const f = fixture();
  assert.equal((await f.submit({ actor: null })).status, 401);
  assert.equal((await f.submit({ actor: { ...actor, role: 'production' } })).status, 403);
  assert.equal((await f.submit({ input: { ...input, customerId: otherId } })).status, 403);
  const sales = { id: 'sales-1', role: 'sales' };
  assert.equal((await f.submit({ actor: sales })).status, 422);
  assert.equal(f.state.orders.length, 0);
  assert.equal((await f.submit({ actor: sales, input: { ...input, customerId: otherId } })).status, 201);
});

test('unknown product and invalid keys are rejected without reserving the key', async () => {
  const f = fixture();
  assert.equal((await f.submit({ key: '' })).status, 422);
  const invalid = await f.submit({ input: { ...input, items: [{ productId: otherId, orderedQty: 1 }] } });
  assert.equal(invalid.status, 422);
  assert.ok(invalid.body.error.details.fields['items.0.productId']);
  assert.equal(f.state.replies.size, 0);
  assert.equal((await f.submit()).status, 201);
});

test('event failure rolls back all writes and the request can be retried', async () => {
  const f = fixture();
  f.breakEvent = true;
  await assert.rejects(f.submit(), /event insert failed/);
  assert.equal(f.state.orders.length, 0);
  assert.equal(f.state.events.length, 0);
  assert.equal(f.state.replies.size, 0);
  f.breakEvent = false;
  assert.equal((await f.submit()).status, 201);
});
