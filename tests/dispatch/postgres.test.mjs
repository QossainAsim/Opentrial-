import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { createDispatchService } from '../../apps/api/src/dispatch/service.mjs';

const url = process.env.ORDERTRAIL_TEST_DATABASE_URL;
const postgres = { skip: url ? false : 'Set ORDERTRAIL_TEST_DATABASE_URL to run the PostgreSQL tests.' };
const migration = await readFile(new URL('../../db/migrations/030_dispatch.sql', import.meta.url), 'utf8');
const idempotencyMigration = await readFile(new URL('../../db/migrations/040_idempotency.sql', import.meta.url), 'utf8');

async function fixture(t, { rejectEvents = false } = {}) {
  const schema = `dispatch_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: url });
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, application_name: schema });
  t.after(async () => {
    try {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally { await admin.end(); }
  });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`
    CREATE TABLE orders (id uuid PRIMARY KEY, status text NOT NULL);
    CREATE TABLE order_items (id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id));
    CREATE TABLE production_batches (id uuid PRIMARY KEY, order_item_id uuid NOT NULL REFERENCES order_items(id));
    CREATE TABLE production_output (batch_id uuid NOT NULL REFERENCES production_batches(id), accepted_qty integer NOT NULL);
    CREATE TABLE order_events (
      order_id uuid NOT NULL REFERENCES orders(id),
      actor_id uuid NOT NULL, type text NOT NULL, visibility text NOT NULL, details jsonb NOT NULL
    );
  `);
  await pool.query(migration);
  await pool.query(idempotencyMigration);
  const [order, item, batch, actor, otherOrder, otherItem] = Array.from({ length: 6 }, () => randomUUID());
  await pool.query("INSERT INTO orders VALUES ($1, 'confirmed'), ($2, 'submitted')", [order, otherOrder]);
  await pool.query('INSERT INTO order_items VALUES ($1, $2), ($3, $4)', [item, order, otherItem, otherOrder]);
  await pool.query('INSERT INTO production_batches VALUES ($1, $2)', [batch, item]);
  await pool.query('INSERT INTO production_output VALUES ($1, 60)', [batch]);
  const service = createDispatchService({
    pool,
    appendOrderEvent: async (client, event) => {
      if (rejectEvents) throw new Error('The audit writer is unavailable.');
      await client.query('INSERT INTO order_events VALUES ($1, $2, $3, $4, $5)',
        [event.orderId, event.actorId, event.type, event.visibility, event.details]);
    },
  });
  const open = (truckCode, key) => service.open(actor, { orderId: order, truckCode, destination: 'Demo receiving dock' }, key);
  const load = (shipment, quantity) => service.replaceManifest(actor, shipment.id, [{ orderItemId: item, quantity }]);
  return { pool, schema, service, open, load, order, item, actor, otherOrder, otherItem };
}

test('dispatches 50 of the 60 ready units and leaves 10 available to a second load', postgres, async (t) => {
  const { pool, service, open, load, order, actor, otherOrder, otherItem } = await fixture(t);
  await assert.rejects(service.open(actor, { orderId: otherOrder, truckCode: 'TRK-0', destination: 'Demo' }), { code: 'ORDER_NOT_CONFIRMED' });
  const first = await open('TRK-1');
  await assert.rejects(service.replaceManifest(actor, first.id, [{ orderItemId: otherItem, quantity: 1 }]), { code: 'ORDER_ITEM_MISMATCH' });
  await assert.rejects(load(first, 65), { code: 'INSUFFICIENT_READY_QTY', status: 409 });
  assert.deepEqual((await service.list(order)).find((load) => load.id === first.id).items, []);
  await load(first, 50);
  await service.transition(actor, first.id, 'seal');
  await assert.rejects(load(first, 49), { code: 'MANIFEST_LOCKED' });
  const dispatched = await service.transition(actor, first.id, 'dispatch');
  assert.equal(dispatched.status, 'dispatched');
  assert.ok(dispatched.dispatchedAt instanceof Date);

  const second = await open('TRK-2');
  await assert.rejects(load(second, 11), { code: 'INSUFFICIENT_READY_QTY', details: { orderItemId: dispatched.items[0].orderItemId, readyToLoad: 10 } });
  assert.equal((await load(second, 10)).items[0].quantity, 10);
  const { rows } = await pool.query("SELECT details FROM order_events WHERE type = 'SHIPMENT_DISPATCHED' AND visibility = 'public'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].details.items[0].quantity, 50);
  assert.equal(rows[0].details.truckCode, undefined);
});

test('cancelling a sealed load releases its stock', postgres, async (t) => {
  const { service, open, load, actor } = await fixture(t);
  const first = await open('TRK-1');
  const second = await open('TRK-2');
  await load(first, 60);
  await service.transition(actor, first.id, 'seal');
  await assert.rejects(load(second, 1), { code: 'INSUFFICIENT_READY_QTY' });
  await service.transition(actor, first.id, 'cancel');
  assert.equal((await load(second, 60)).items[0].quantity, 60);
});

test('two concurrent trucks cannot book the same ready units', postgres, async (t) => {
  const { pool, schema, service, open, load, order, item } = await fixture(t);
  const [first, second] = await Promise.all([open('TRK-1'), open('TRK-2')]);
  const blocker = await pool.connect();
  let allocation;
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM order_items WHERE id = $1 FOR UPDATE', [item]);
    allocation = Promise.allSettled([load(first, 40), load(second, 40)]);
    await waitForAllocations(pool, schema);
  } finally {
    try { await blocker.query('ROLLBACK'); }
    finally { blocker.release(); }
  }
  const attempts = await allocation;
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(attempts.find(({ status }) => status === 'rejected').reason.code, 'INSUFFICIENT_READY_QTY');
  const loads = await service.list(order);
  assert.equal(loads.flatMap(({ items }) => items).reduce((total, row) => total + row.quantity, 0), 40);
});

test('an audit write failure rolls back the shipment', postgres, async (t) => {
  const { pool, service, open, order } = await fixture(t, { rejectEvents: true });
  await assert.rejects(open('TRK-1', 'create-load'), /audit writer is unavailable/);
  assert.deepEqual(await service.list(order), []);
  assert.equal((await pool.query('SELECT * FROM idempotency_requests')).rowCount, 0);
});

test('concurrent retries return the same shipment and conflicting reuse is rejected', postgres, async (t) => {
  const { pool, service, open, order } = await fixture(t);
  const [first, retry] = await Promise.all([open('TRK-1', 'create-load'), open('TRK-1', 'create-load')]);
  assert.deepEqual(first, retry);
  assert.equal((await service.list(order)).length, 1);
  assert.equal((await pool.query("SELECT * FROM order_events WHERE type = 'SHIPMENT_OPENED'")).rowCount, 1);
  await assert.rejects(open('TRK-2', 'create-load'), { status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
});

async function waitForAllocations(pool, schema) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const { rows: [activity] } = await pool.query(`
      SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
       WHERE application_name = $1 AND wait_event_type = 'Lock'
         AND query LIKE 'SELECT id FROM order_items WHERE order_id =%'
    `, [schema]);
    if (activity.waiting === 2) return;
    await sleep(25);
  }
  assert.fail('Both clients should be waiting for the same order-item lock.');
}
