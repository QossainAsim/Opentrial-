import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareCustomerOrder, sendCustomerOrder } from './intake-api.mjs';

const productId = '00000000-0000-4000-8000-000000000004';
const order = { id: '00000000-0000-4000-8000-000000000001', status: 'submitted' };
const makeDraft = () => ({
  reference: '100 chairs', promisedDate: '2027-01-03', customerId: 'not from the form',
  items: [{ productId, orderedQty: '100', internalCost: 50 }],
});
const makeAttempt = () => prepareCustomerOrder(makeDraft(), { createKey: () => 'attempt-1' });

test('intake snapshots only the contract fields and sends the session-scoped JSON request', async () => {
  const draft = makeDraft();
  const attempt = prepareCustomerOrder(draft, { createKey: () => 'attempt-1' });
  draft.items[0].orderedQty = '1';
  const signal = new AbortController().signal;
  const result = await sendCustomerOrder(attempt, { signal, fetcher: async (url, options) => {
    assert.equal(url, '/api/orders');
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.signal, signal);
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json', 'Idempotency-Key': 'attempt-1' });
    assert.deepEqual(JSON.parse(options.body), {
      reference: '100 chairs', promisedDate: '2027-01-03', items: [{ productId, orderedQty: 100 }],
    });
    return Response.json(order, { status: 201 });
  } });
  assert.deepEqual(result, { kind: 'created', order });
  assert.notEqual(prepareCustomerOrder(draft, { createKey: () => 'attempt-2' }).key, attempt.key);
});

test('uncertain responses may be retried without changing the original body or key', async () => {
  const attempt = makeAttempt();
  const sent = [];
  const fetcher = async (_, options) => {
    sent.push(options);
    if (sent.length === 1) throw new TypeError('Connection lost');
    return Response.json(order, { status: 201 });
  };
  assert.deepEqual(await sendCustomerOrder(attempt, { fetcher }), { kind: 'retry' });
  assert.equal((await sendCustomerOrder(attempt, { fetcher })).order.id, order.id);
  assert.deepEqual(sent[0], sent[1]);
});

test('intake differentiates sign-in, forbidden, key conflict and field errors', async () => {
  const fields = { 'items.0.productId': 'Select an existing product.' };
  for (const [status, expected] of [
    [401, { kind: 'signed-out' }], [403, { kind: 'forbidden' }],
    [409, { kind: 'conflict' }], [422, { kind: 'invalid', fields }],
    [500, { kind: 'retry' }],
  ]) {
    assert.deepEqual(await sendCustomerOrder(makeAttempt(), {
      fetcher: async () => Response.json({ error: { details: { fields } } }, { status }),
    }), expected);
  }
});

test('a malformed creation response never navigates to tracking', async () => {
  assert.deepEqual(await sendCustomerOrder(makeAttempt(), {
    fetcher: async () => Response.json({ id: 'not-an-order-id' }, { status: 201 }),
  }), { kind: 'retry' });
});

test('explicit cancellation remains an abort rather than a retry prompt', async () => {
  const controller = new AbortController();
  const error = new DOMException('Aborted', 'AbortError');
  controller.abort(error);
  await assert.rejects(sendCustomerOrder(makeAttempt(), {
    signal: controller.signal,
    fetcher: async (_, { signal }) => { signal.throwIfAborted(); },
  }), error);
});
