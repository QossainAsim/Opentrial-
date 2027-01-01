import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createPostgresOrderRepository, appendOrderEvent } from './postgres-repository.mjs';
import { submitOrder } from './submit-order.mjs';
import { confirmOrder } from './confirm-order.mjs';
import { readOrder } from './read-order.mjs';
import { listOrders } from './list-orders.mjs';
import { createDispatchService } from '../dispatch/service.mjs';

function fakePool({ rollbackFails = false } = {}) {
  const calls = [];
  const client = {
    query: async (sql, params) => {
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql === 'ROLLBACK' && rollbackFails) throw new Error('rollback connection failed');
      return { rows: [], rowCount: 0 };
    },
    release: error => calls.push({ released: true, error }),
  };
  return { calls, connect: async () => client };
}

const scope = { actorId: randomUUID(), action: 'submit-order', key: 'one' };

test('repository locks idempotency scope before reading and commits a successful reply', async () => {
  const pool = fakePool();
  const response = await createPostgresOrderRepository(pool).withIdempotency(scope, async (tx, prior) => {
    assert.equal(prior, undefined);
    const response = { status: 201, body: { id: randomUUID() } };
    await tx.saveReply({ fingerprint: 'f'.repeat(64), response });
    return response;
  });
  assert.equal(response.status, 201);
  assert.equal(pool.calls[0].sql, 'BEGIN ISOLATION LEVEL READ COMMITTED');
  assert.match(pool.calls[1].sql, /pg_advisory_xact_lock/);
  assert.deepEqual(pool.calls[1].params, [JSON.stringify(Object.values(scope))]);
  assert.match(pool.calls[2].sql, /FROM idempotency_requests/);
  assert.match(pool.calls[3].sql, /INSERT INTO idempotency_requests/);
  assert.equal(pool.calls[4].sql, 'COMMIT');
  assert.deepEqual(pool.calls[5], { released: true, error: undefined });
});

test('unsuccessful service result rolls back; exceptions also release the client', async () => {
  const pool = fakePool();
  const repository = createPostgresOrderRepository(pool);
  assert.deepEqual(await repository.withIdempotency(scope, async () => ({ status: 409 })), { status: 409 });
  assert.equal(pool.calls.at(-2).sql, 'ROLLBACK');
  await assert.rejects(repository.withIdempotency(scope, async () => { throw new Error('write failure'); }), /write failure/);
  assert.equal(pool.calls.at(-2).sql, 'ROLLBACK');
  assert.equal(pool.calls.at(-1).released, true);
  const broken = fakePool({ rollbackFails: true });
  await assert.rejects(createPostgresOrderRepository(broken).withIdempotency(scope, async () => { throw new Error('write failure'); }), /write failure/);
  assert.match(broken.calls.at(-1).error.message, /rollback connection failed/);
});

test('timeline SQL includes visibility and maps allowlisted fields rather than private notes', async () => {
  const orderId = randomUUID();
  const event = { id: randomUUID(), orderId, actorId: scope.actorId, type: 'SHIPMENT_DELIVERY_RECORDED', visibility: 'public', occurredAt: new Date(), details: {
    reference: 'SHP-' + randomUUID(), outcome: 'delivery_exception', deliveredQty: 49, damagedQty: 1, missingQty: 0, receiverName: 'Private recipient', notes: 'Private note' } };
  const repository = createPostgresOrderRepository({ query: async (sql, params) => {
    assert.match(sql, /visibility = \$2/);
    assert.deepEqual(params, [orderId, 'public']);
    return { rows: [event] };
  } });
  const [row] = await repository.listOrderEvents({ orderId, visibility: 'public' });
  assert.match(row.message, /49 delivered, 1 damaged, 0 missing/);
  assert.doesNotMatch(JSON.stringify(row), /Private recipient|Private note/);
});

const databaseUrl = process.env.ORDERTRAIL_TEST_DATABASE_URL;
test('PostgreSQL order repository: concurrent submission replay, confirmation, scoped reads and dispatch progress', { skip: !databaseUrl }, async () => {
  // Only run against an explicitly supplied disposable database; isolate every
  // run in a random schema, including concurrent runs. Never drop other schema.
  const { default: pg } = await import('pg');
  const schema = `order_repository_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    for (const name of ['001_customer_orders.sql', '030_dispatch.sql', '040_idempotency.sql', '050_delivery_receipts.sql', '060_delivery_evidence.sql']) {
      await pool.query(await readFile(new URL(`../../../../db/migrations/${name}`, import.meta.url), 'utf8'));
    }
    const customer = { id: randomUUID(), role: 'customer', customerId: randomUUID() };
    const another = { id: randomUUID(), role: 'customer', customerId: randomUUID() };
    const sales = { id: randomUUID(), role: 'sales' };
    const dispatch = { id: randomUUID(), role: 'dispatch' };
    const productId = randomUUID();
    await pool.query('INSERT INTO customers VALUES ($1, $2), ($3, $4)', [customer.customerId, 'Buyer A', another.customerId, 'Buyer B']);
    await pool.query('INSERT INTO products VALUES ($1, $2, $3)', [productId, 'CHR-01', 'Oak Chair']);
    const repository = createPostgresOrderRepository(pool);
    const input = { reference: '100 chairs', promisedDate: '2027-01-03', items: [{ productId, orderedQty: 100 }] };
    const submit = key => submitOrder({ actor: customer, key, input, repository });
    // Simulate a database failure at the audit write. The inserted order/items
    // and idempotency record must not survive; retrying the same key is valid.
    await pool.query(`CREATE FUNCTION fail_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'forced event failure'; END; $$;
      CREATE TRIGGER reject_event BEFORE INSERT ON order_events
      FOR EACH ROW EXECUTE FUNCTION fail_event()`);
    await assert.rejects(submit('same'), /forced event failure/);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM orders')).rows[0].count, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM order_items')).rows[0].count, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM idempotency_requests')).rows[0].count, 0);
    await pool.query('DROP TRIGGER reject_event ON order_events; DROP FUNCTION fail_event()');
    const [created, replayed] = await Promise.all([submit('same'), submit('same')]);
    assert.equal(created.status, 201);
    assert.deepEqual(created, replayed);
    const id = created.body.id;
    const itemId = created.body.items[0].id;
    assert.equal(created.body.customerId, customer.customerId);
    assert.equal(created.body.promisedDate, input.promisedDate);
    assert.equal(created.body.items[0].toProduce, 100);
    assert.equal((await submitOrder({ actor: customer, key: 'same', input: { ...input, reference: 'Different' }, repository })).status, 409);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM orders')).rows[0].count, 1);
    assert.equal((await readOrder({ actor: another, orderId: id, repository })).status, 404);
    assert.equal((await readOrder({ actor: another, orderId: id, timeline: true, repository })).status, 404);
    assert.deepEqual((await listOrders({ actor: another, params: new URLSearchParams(), repository })).body.items, []);
    assert.equal((await confirmOrder({ actor: customer, orderId: id, key: 'confirm', input: {}, repository })).status, 403);
    const confirm = key => confirmOrder({ actor: sales, orderId: id, key, input: {}, repository });
    const [confirmation, replayConfirmation] = await Promise.all([confirm('same-confirm'), confirm('same-confirm')]);
    assert.equal(confirmation.status, 200);
    assert.deepEqual(confirmation, replayConfirmation);
    assert.equal((await confirm('other-confirm')).status, 409);
    // An uncertain create reply remains the original submitted response after sales confirms.
    assert.deepEqual(await submit('same'), created);
    const confirmed = (await listOrders({ actor: sales, params: new URLSearchParams('status=confirmed'), repository })).body.items;
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0].status, 'confirmed');
    // Only simulate the production dependency, not a production API. Dispatch uses
    // the real PostgreSQL service and its own rules against that accepted output.
    const batchId = randomUUID();
    await pool.query('INSERT INTO production_batches VALUES ($1, $2)', [batchId, itemId]);
    await pool.query('INSERT INTO production_output VALUES ($1, $2)', [batchId, 60]);
    const shipments = createDispatchService({ pool, appendOrderEvent });
    const shipment = await shipments.open(dispatch.id, { orderId: id, truckCode: 'TRK-01', destination: 'Test pickup' }, 'open');
    await assert.rejects(shipments.replaceManifest(dispatch.id, shipment.id, [{ orderItemId: itemId, quantity: 65 }], 'too-many'), /Only 60 units/);
    await shipments.replaceManifest(dispatch.id, shipment.id, [{ orderItemId: itemId, quantity: 50 }], 'load');
    await shipments.transition(dispatch.id, shipment.id, 'seal', 'seal');
    await shipments.transition(dispatch.id, shipment.id, 'dispatch', 'dispatch');
    const detail = (await readOrder({ actor: customer, orderId: id, repository })).body;
    assert.deepEqual(Object.fromEntries(['orderedQty','toProduce','readyToLoad','loaded','dispatched'].map(k => [k, detail.items[0][k]])),
      { orderedQty: 100, toProduce: 40, readyToLoad: 10, loaded: 0, dispatched: 50 });
    const history = (await readOrder({ actor: customer, orderId: id, timeline: true, repository })).body.items;
    assert.deepEqual(history.map(x => x.type).sort(), ['ORDER_CONFIRMED','ORDER_SUBMITTED','SHIPMENT_DISPATCHED']);
    assert.ok(history.every(x => !('actorId' in x)));
    assert.match(history.find(x => x.type === 'SHIPMENT_DISPATCHED').message, /50 units/);
    assert.equal((await repository.listProducts())[0].sku, 'CHR-01');
    assert.equal((await repository.listCustomers()).length, 2);
  } finally {
    try { await pool.end(); await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await admin.end(); }
  }
});
