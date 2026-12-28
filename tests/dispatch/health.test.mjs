import assert from 'node:assert/strict';
import test from 'node:test';
import { createOrderTrailApp } from '../../apps/api/src/app.mjs';

test('the deployment probe reports missing schema or an unavailable database and recovers', async () => {
  let schemaReady = false;
  let offline = false;
  const handle = createOrderTrailApp({
    releaseCommit: 'test-commit',
    pool: { query: async () => {
      if (offline) throw new Error('private database connection error');
      return { rows: [{ ready: schemaReady }] };
    } },
    readSession: async () => assert.fail('Deployment probes do not use a session.'),
    orderRepository: {},
    appendOrderEvent: async () => assert.fail('Deployment probes do not write events.'),
  });
  const read = (method) => handle(new Request('https://ordertrail.example/api/healthz', { method }));

  assert.equal((await read('POST')).headers.get('Allow'), 'GET');
  assert.equal((await read('GET')).status, 503);
  schemaReady = true;
  offline = true;
  const failure = await read('GET');
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), { status: 'unavailable', commit: 'test-commit' });
  offline = false;
  const success = await read('GET');
  assert.equal(success.status, 200);
  assert.equal(success.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await success.json(), { status: 'ok', commit: 'test-commit' });
});
