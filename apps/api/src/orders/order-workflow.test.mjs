import assert from 'node:assert/strict';
import test from 'node:test';
import { submitOrder } from './submit-order.mjs';
import { confirmOrder } from './confirm-order.mjs';
import { readOrder } from './read-order.mjs';
import { createOrderHandler } from './http.mjs';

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
    repository,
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

const origin = 'https://ordertrail.test';
const orderUrl = '/api/orders/' + orderId;
const request = (path, { method = 'GET', body, headers } = {}) =>
  new Request(origin + path, { method, headers, body });
const post = (path, json, key) => request(path, {
  method: 'POST', body: JSON.stringify(json),
  headers: { 'Content-Type': 'application/json', Origin: origin, 'Idempotency-Key': key },
});

test('HTTP routes submit and replay 100 chairs, confirm, and hide both reads from customer B', async () => {
  const f = fixture();
  const handle = createOrderHandler(f.repository, { appOrigin: origin });
  const created = await handle(post('/api/orders', input, 'submit-http'), customer);
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'private, no-store');
  const order = await created.json();
  assert.equal(order.status, 'submitted');
  assert.equal(order.items[0].orderedQty, 100);
  assert.equal('internalNote' in order, false);
  assert.equal('internalCost' in order.items[0], false);
  assert.deepEqual(await (await handle(post('/api/orders', input, 'submit-http'), customer)).json(), order);
  assert.equal(f.state.events.length, 1);

  const confirmed = await handle(post(orderUrl + '/confirm', {}, 'confirm-http'), sales);
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).status, 'confirmed');
  assert.equal((await (await handle(request(orderUrl), customer)).json()).items[0].toProduce, 100);
  for (const path of [orderUrl, orderUrl + '/timeline']) {
    const denied = await handle(request(path), other);
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), { error: { code: 'ORDER_NOT_FOUND', message: 'Order not found.' } });
  }
  const log = await (await handle(request(orderUrl + '/timeline'), customer)).json();
  assert.deepEqual(log.items.map(e => e.type), ['ORDER_CONFIRMED', 'ORDER_SUBMITTED']);
  assert.ok(log.items.every(e => !('actorId' in e)));
});

test('HTTP writes return the expected errors without starting a transaction', async () => {
  const f = fixture();
  const handle = createOrderHandler(f.repository, { appOrigin: origin });
  const start = '/api/orders';
  const send = headers => request(start, { method: 'POST', body: '{', headers });
  assert.equal((await handle(post(start, input, 'a'), null)).status, 401);
  assert.equal((await handle(post(orderUrl + '/confirm', {}, 'confirm'), customer)).status, 403);
  assert.equal((await handle(send({ Origin: 'https://unrelated.test' }), customer)).status, 403);
  assert.equal((await handle(send({ 'Sec-Fetch-Site': 'cross-site' }), customer)).status, 403);
  assert.equal((await handle(send({ 'Content-Type': 'text/plain', Origin: origin }), customer)).status, 415);
  assert.equal((await handle(send({ 'Content-Type': 'application/json', Origin: origin }), customer)).status, 400);
  assert.equal((await handle(post(start, input, ''), customer)).status, 422);
  assert.equal(f.state.order, null);
  assert.equal(f.state.events.length, 0);
});

test('HTTP adapter leaves list and teammate routes alone and reports allowed methods', async () => {
  const handle = createOrderHandler(fixture().repository);
  assert.equal(await handle(request('/api/shipments'), sales), null);
  assert.equal(await handle(request('/api/orders?status=confirmed'), sales), null);
  assert.equal(await handle(request('/api/orders-extra'), sales), null);
  const notAllowed = await handle(request(orderUrl + '/confirm'), sales);
  assert.equal(notAllowed.status, 405);
  assert.equal(notAllowed.headers.get('allow'), 'POST');
});
