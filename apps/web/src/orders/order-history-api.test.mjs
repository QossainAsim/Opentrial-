import test from 'node:test';
import assert from 'node:assert/strict';
import { loadOrderHistory, orderProgress, filterOrders } from './order-history-api.mjs';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const row = (n, reference, status, dispatched) => ({ id: id(n), reference, status, promisedDate: '2027-01-03',
  orderedQty: 100, toProduce: 100 - dispatched, readyToLoad: 0, loaded: 0, dispatched,
  customerId: 'private-to-list-view', customerName: 'Example buyer' });
const rows = [row(1, '100 Chairs', 'confirmed', 50), row(2, 'Tables', 'submitted', 0), row(3, 'Office chairs', 'confirmed', 100)];

test('history loads only from the existing session and maps public list fields', async () => {
  const signal = new AbortController().signal;
  const result = await loadOrderHistory({ signal, fetcher: async (path, options) => {
    assert.equal(path, '/api/orders');
    assert.deepEqual(options, { credentials: 'same-origin', cache: 'no-store', signal });
    return Response.json({ items: rows });
  } });
  assert.equal(result.kind, 'ready');
  assert.equal(result.orders.length, 3);
  assert.equal(result.orders[0].dispatched, 50);
  assert.equal('customerId' in result.orders[0], false);
  assert.equal('customerName' in result.orders[0], false);
});
test('empty history is a successful result', async () => {
  assert.deepEqual(await loadOrderHistory({ fetcher: async () => Response.json({ items: [] }) }), { kind: 'ready', orders: [] });
});
test('history does not return data after sign-out, denial or server failure', async () => {
  for (const [status, kind] of [[401, 'signed-out'], [403, 'forbidden'], [500, 'error']]) {
    assert.deepEqual(await loadOrderHistory({ fetcher: async () => Response.json({ items: rows }, { status }) }), { kind });
  }
});
test('duplicate, unsafe IDs and inconsistent quantity payloads are rejected', async () => {
  for (const items of [[rows[0], rows[0]], [{ ...rows[0], id: '../bad' }], [{ ...rows[0], dispatched: 101 }], [null]]) {
    assert.deepEqual(await loadOrderHistory({ fetcher: async () => Response.json({ items }) }), { kind: 'error' });
  }
});
test('network failure becomes a recoverable error; cancellation remains cancellation', async () => {
  assert.deepEqual(await loadOrderHistory({ fetcher: async () => { throw new Error('offline'); } }), { kind: 'error' });
  const signal = AbortSignal.abort();
  await assert.rejects(loadOrderHistory({ signal, fetcher: async (_, options) => options.signal.throwIfAborted() }), { name: 'AbortError' });
});
test('status and reference filters handle pending, partial and fully dispatched orders', () => {
  assert.deepEqual(rows.map(orderProgress), ['confirmed', 'awaiting', 'dispatched']);
  assert.deepEqual(filterOrders(rows, { search: ' CHAIRS ' }).map(order => order.id), [id(1), id(3)]);
  assert.deepEqual(filterOrders(rows, { search: 'chairs', status: 'dispatched' }).map(order => order.id), [id(3)]);
  assert.deepEqual(filterOrders(rows, { search: 'absent' }), []);
  assert.deepEqual(filterOrders(rows, { status: 'awaiting' }).map(order => order.id), [id(2)]);
});
