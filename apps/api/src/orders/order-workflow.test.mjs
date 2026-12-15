import assert from 'node:assert/strict';
import test from 'node:test';
import { submitOrder } from './submit-order.mjs';
import { confirmOrder } from './confirm-order.mjs';
import { readOrder } from './read-order.mjs';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const orderId = id(1), buyerId = id(2), otherBuyerId = id(3), chair = id(4);
const customer = { id: id(5), role: 'customer', customerId: buyerId };
const other = { id: id(6), role: 'customer', customerId: otherBuyerId };
const sales = { id: id(7), role: 'sales' };
const input = { reference: '100 chairs', promisedDate: '2027-01-03', items: [{ productId: chair, orderedQty: 100 }] };
const time = '2026-12-15T11:00:00.000Z';

function fixture() {
  let state = { order: null, events: [], replies: new Map() };
  let queue = Promise.resolve();
  const f = { get state() { return state; }, failEvent: false, readQueries: [], eventQueries: [] };
  const repository = {
    withIdempotency(scope, run) {
      const result = queue.then(async () => {
        const draft = structuredClone(state);
        const key = JSON.stringify(scope);
        const tx = {
          existingProductIds: async ids => ids.filter(x => x === chair),
          customerExists: async x => [buyerId, otherBuyerId].includes(x),
          async insertSubmittedOrder(value) {
            draft.order = {
              ...value, id: orderId, customerName: 'Demo buyer A', status: 'submitted', confirmedAt: null,
              internalNote: 'staff only', items: value.items.map(i => ({
                ...i, id: id(8), sku: 'CHR-01', productName: 'Chair', toProduce: i.orderedQty, readyToLoad: 0,
                loaded: 0, dispatched: 0, internalCost: 50,
              })),
            };
            return draft.order;
          },
          findOrderForUpdate: async value => draft.order?.id === value ? draft.order : null,
          async markConfirmed(value) {
            if (draft.order?.id !== value || draft.order.status !== 'submitted') return null;
            draft.order.status = 'confirmed';
            draft.order.confirmedAt = time;
            return draft.order;
          },
          async appendEvent(event) {
            if (f.failEvent) throw new Error('event write failed');
            draft.events.unshift({ ...event, id: id(100 + draft.events.length), occurredAt: time, message: event.type });
          },
          async saveReply(reply) { draft.replies.set(key, structuredClone(reply)); },
        };
        const response = await run(tx, draft.replies.get(key));
        if ([200,201].includes(response.status)) state = draft;
        return structuredClone(response);
      });
      queue = result.catch(() => {});
      return result;
    },
    async findOrder(query) {
      f.readQueries.push(query);
      // Deliberately vulnerable stub: service must refuse records outside its scope.
      return structuredClone(state.order);
    },
    async listOrderEvents(query) { f.eventQueries.push(query); return structuredClone(state.events); },
  };
  Object.assign(f, {
    submit: () => submitOrder({ actor: customer, input, key: 'submit-1', repository }),
    confirm: overrides => confirmOrder({ actor: sales, orderId, key: 'confirm-1', input: {}, repository, ...overrides }),
    read: overrides => readOrder({ actor: customer, orderId, repository, ...overrides }),
  });
  return f;
}

test('customer submits 100 chairs, sales confirms, and customer B sees only 404', async () => {
  const f = fixture();
  assert.equal((await f.submit()).body.items[0].orderedQty, 100);
  assert.equal(f.state.order.status, 'submitted');
  assert.equal((await f.confirm()).status, 200);
  const detail = await f.read();
  assert.equal(detail.body.status, 'confirmed');
  assert.equal(detail.body.items[0].toProduce, 100);
  assert.equal(detail.body.confirmedAt, time);
  assert.equal('internalNote' in detail.body, false);
  assert.equal('internalCost' in detail.body.items[0], false);
  const denied = await f.read({ actor: other });
  assert.equal(denied.status, 404);
  assert.deepEqual(denied, await f.read({ orderId: id(99) }));
  assert.equal((await f.read({ actor: other, timeline: true })).status, 404);
  assert.deepEqual(f.eventQueries, []);
  assert.deepEqual(f.readQueries[1], { orderId, customerId: otherBuyerId });
});
test('only customer-visible events cross the customer boundary', async () => {
  const f = fixture(); await f.submit(); await f.confirm();
  f.state.events.unshift(
    { orderId, type: 'STAFF_NOTE', visibility: 'staff', message: 'not public', actorId: sales.id },
    { orderId: id(99), type: 'ORDER_SUBMITTED', visibility: 'public', message: 'wrong order' },
  );
  const timeline = await f.read({ timeline: true });
  assert.deepEqual(timeline.body.items.map(e => e.type), ['ORDER_CONFIRMED','ORDER_SUBMITTED']);
  assert.ok(timeline.body.items.every(e => !('actorId' in e)));
  assert.deepEqual(f.eventQueries[0], { orderId, visibility: 'public' });
  assert.equal((await f.read({ actor: sales, timeline: true })).body.items[0].type, 'STAFF_NOTE');
});
test('confirmation rejects unauthorized roles and invalid input before transaction writes', async () => {
  const f = fixture(); await f.submit();
  assert.equal((await f.confirm({ actor: null })).status, 401);
  assert.equal((await f.confirm({ actor: customer })).status, 403);
  assert.equal((await f.confirm({ orderId: 'not-a-uuid' })).status, 404);
  assert.equal((await f.confirm({ key: '' })).status, 422);
  assert.equal((await f.confirm({ input: { actorId: sales.id } })).status, 422);
  assert.equal((await f.confirm({ orderId: id(99) })).status, 404);
  assert.equal(f.state.order.status, 'submitted');
  assert.equal(f.state.events.length, 1);
});
test('same-key replay remains successful and a new attempt returns 409', async () => {
  const f = fixture(); await f.submit();
  const a = await f.confirm();
  assert.deepEqual(await f.confirm({ orderId: orderId.toUpperCase() }), a);
  assert.equal((await f.confirm({ key: 'new-key' })).status, 409);
  assert.equal((await f.confirm({ orderId: id(99) })).body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(f.state.events.filter(e => e.type === 'ORDER_CONFIRMED').length, 1);
});
test('different concurrent request keys cannot create two confirmations', async () => {
  const f = fixture(); await f.submit();
  const results = await Promise.all([f.confirm(), f.confirm({ key: 'other-key' })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200,409]);
  assert.equal(f.state.events.filter(e => e.type === 'ORDER_CONFIRMED').length, 1);
});
test('confirmation event failure rolls back without reserving its key', async () => {
  const f = fixture(); await f.submit(); f.failEvent = true;
  await assert.rejects(f.confirm(), /event write failed/);
  assert.equal(f.state.order.status, 'submitted');
  assert.equal(f.state.events.length, 1);
  f.failEvent = false;
  assert.equal((await f.confirm()).status, 200);
});
