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

test('dispatch list returns the same 100-chair order only after sales confirms it', async () => {
  const f = fixture();
  const queries = [];
  f.repository.listOrders = async query => {
    queries.push(query);
    return f.state.order ? [structuredClone(f.state.order)] : [];
  };
  const handle = createOrderHandler(f.repository);
  const dispatch = { id: id(11), role: 'dispatch' };
  const queue = '/api/orders?status=confirmed';
  const created = await (await handle(post('/api/orders', input, 'submit-queue'), customer)).json();
  assert.deepEqual(await (await handle(request(queue), dispatch)).json(), { items: [] });
  assert.equal((await handle(post(orderUrl + '/confirm', {}, 'confirm-queue'), sales)).status, 200);
  assert.deepEqual(await (await handle(request(queue), dispatch)).json(), { items: [{
    id: created.id, reference: '100 chairs', customerId: buyerId, customerName: 'Demo buyer A',
    status: 'confirmed', promisedDate: '2027-01-03', confirmedAt: time,
    orderedQty: 100, toProduce: 100, readyToLoad: 0, loaded: 0, dispatched: 0,
  }] });
  // Even an adapter that returns unfiltered results must not leak customer A's order.
  assert.deepEqual(await (await handle(request('/api/orders'), other)).json(), { items: [] });
  assert.equal((await (await handle(request('/api/orders'), customer)).json()).items[0].id, created.id);
  assert.deepEqual(queries, [
    { status: 'confirmed' }, { status: 'confirmed' }, { customerId: otherBuyerId }, { customerId: buyerId },
  ]);
});

test('order list rejects unsupported filters and sessions before a repository read', async () => {
  const f = fixture();
  f.repository.listOrders = () => assert.fail('Invalid requests should not query orders');
  const handle = createOrderHandler(f.repository);
  for (const suffix of ['?status=bad', '?status=submitted&status=confirmed', '?customerId=' + buyerId]) {
    assert.equal((await handle(request('/api/orders' + suffix), customer)).status, 400);
  }
  assert.equal((await handle(request('/api/orders'), null)).status, 401);
  assert.equal((await handle(request('/api/orders'), { id: id(9), role: 'driver' })).status, 403);
  assert.equal((await handle(request('/api/orders'), { id: id(9), role: 'customer' })).status, 403);
});

test('order list sums progress across products without returning private item fields', async () => {
  const f = fixture();
  await f.submit();
  await f.confirm();
  f.state.order.items = [
    { orderedQty: 100, toProduce: 40, readyToLoad: 10, loaded: 0, dispatched: 50, internalCost: 50 },
    { orderedQty: 12, toProduce: 2, readyToLoad: 3, loaded: 7, dispatched: 0, internalCost: 20 },
  ];
  f.repository.listOrders = async () => [structuredClone(f.state.order)];
  const response = await createOrderHandler(f.repository)(request('/api/orders'), customer);
  const { items: [summary] } = await response.json();
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(
    [summary.orderedQty, summary.toProduce, summary.readyToLoad, summary.loaded, summary.dispatched],
    [112, 42, 13, 7, 50],
  );
  assert.equal('items' in summary, false);
  assert.equal('internalNote' in summary, false);
});

test('a lost intake response can be replayed after sales confirms the same 100-chair order', async () => {
  const { prepareCustomerOrder, sendCustomerOrder } = await import('../../../web/src/orders/intake-api.mjs');
  const f = fixture();
  const handle = createOrderHandler(f.repository, { appOrigin: origin });
  const attempt = prepareCustomerOrder(input, { createKey: () => 'retry-intake' });
  let returnedId;
  const fetcher = async (path, options) => {
    const headers = new Headers(options.headers);
    headers.set('Origin', origin);
    const response = await handle(request(path, { ...options, headers }), customer);
    if (!returnedId) {
      assert.equal(response.status, 201);
      returnedId = (await response.json()).id;
      throw new TypeError('Response lost after commit');
    }
    return response;
  };
  assert.deepEqual(await sendCustomerOrder(attempt, { fetcher }), { kind: 'retry' });
  assert.equal(f.state.replies.size, 1);
  assert.equal(f.state.events.length, 1);
  const confirm = await handle(post(orderUrl + '/confirm', {}, 'confirm-lost-intake'), sales);
  assert.equal(confirm.status, 200);
  const outcome = await sendCustomerOrder(attempt, { fetcher });
  assert.equal(outcome.kind, 'created');
  assert.equal(outcome.order.id, returnedId);
  assert.equal(outcome.order.items[0].orderedQty, 100);
  assert.equal(f.state.order.status, 'confirmed');
  assert.deepEqual(f.state.events.map(e => e.type), ['ORDER_CONFIRMED', 'ORDER_SUBMITTED']);
  assert.equal(f.state.replies.size, 2);
  const tracking = await handle(request(orderUrl), customer);
  assert.equal(tracking.status, 200);
  assert.equal((await tracking.json()).status, 'confirmed');
  for (const path of [orderUrl, orderUrl + '/timeline']) {
    assert.equal((await handle(request(path), other)).status, 404);
  }
});
