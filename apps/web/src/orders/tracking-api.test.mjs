import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTracking } from './tracking-api.mjs';

const id = 'b42af023-0601-45d1-80a1-d425c1bfac23';
const url = '/api/orders/' + id;
const detail = { id, items: [] };
const event = { id: 'e1', message: '50 units dispatched' };

test('loads detail and public timeline using the existing session on the same origin', async () => {
  const requests = [];
  const signal = new AbortController().signal;
  const result = await loadTracking(id, { signal, fetcher: async (path, options) => {
    requests.push(path);
    assert.deepEqual(options, { signal, credentials: 'same-origin', cache: 'no-store' });
    return Response.json(path === url ? detail : { items: [event] });
  } });
  assert.deepEqual(requests, [url, url + '/timeline']);
  assert.deepEqual(result, { kind: 'ready', detail, events: [event] });
});

test('does not query routes for an invalid order ID', async () => {
  assert.deepEqual(await loadTracking('../invalid', { fetcher: () => assert.fail('unexpected request') }), { kind: 'missing' });
});

test('does not expose detail if either response denies access', async () => {
  for (const [status, kind] of [[401, 'signed-out'], [403, 'missing'], [404, 'missing'], [503, 'error']]) {
    assert.deepEqual(await loadTracking(id, { fetcher: async path =>
      path === url ? Response.json(detail) : new Response(null, { status }) }), { kind });
  }
});

test('rejects a mismatched order payload', async () => {
  assert.deepEqual(await loadTracking(id, { fetcher: async () => Response.json({ id: id.replace(/^b/, 'c'), items: [] }) }), { kind: 'error' });
});
