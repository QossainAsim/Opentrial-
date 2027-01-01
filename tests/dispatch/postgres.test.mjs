import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { createDispatchService } from '../../apps/api/src/dispatch/service.mjs';
import { createDispatchHandler } from '../../apps/api/src/dispatch/http.mjs';
import { deliveryPhoto, signedDeliverySlip } from './delivery-files.mjs';

const url = process.env.ORDERTRAIL_TEST_DATABASE_URL;
const postgres = { skip: url ? false : 'Set ORDERTRAIL_TEST_DATABASE_URL to run the PostgreSQL tests.' };
const migration = await readFile(new URL('../../db/migrations/030_dispatch.sql', import.meta.url), 'utf8');
const idempotencyMigration = await readFile(new URL('../../db/migrations/040_idempotency.sql', import.meta.url), 'utf8');
const deliveryMigration = await readFile(new URL('../../db/migrations/050_delivery_receipts.sql', import.meta.url), 'utf8');
const evidenceMigration = await readFile(new URL('../../db/migrations/060_delivery_evidence.sql', import.meta.url), 'utf8');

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
  await pool.query(deliveryMigration);
  await pool.query(evidenceMigration);
  const [order, item, batch, actor, otherOrder, otherItem] = Array.from({ length: 6 }, () => randomUUID());
  await pool.query("INSERT INTO orders VALUES ($1, 'confirmed'), ($2, 'submitted')", [order, otherOrder]);
  await pool.query('INSERT INTO order_items VALUES ($1, $2), ($3, $4)', [item, order, otherItem, otherOrder]);
  await pool.query('INSERT INTO production_batches VALUES ($1, $2)', [batch, item]);
  await pool.query('INSERT INTO production_output VALUES ($1, 60)', [batch]);
  const service = createDispatchService({
    pool,
    appendOrderEvent: async (client, event) => {
      if (rejectEvents === true || rejectEvents === event.type) throw new Error('The audit writer is unavailable.');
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

test('the shipment HTTP flow preserves an idempotent departure in PostgreSQL', postgres, async (t) => {
  const { pool, service, actor, order, item } = await fixture(t);
  const handler = createDispatchHandler(service);
  const call = (method, path, key, input) => handler(new Request(`https://ordertrail.example${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input),
  }), { id: actor, role: 'dispatch' });
  const open = await call('POST', '/api/shipments', 'open', { orderId: order, truckCode: 'TRK-1', destination: 'Demo' });
  assert.equal(open.status, 201);
  const load = await open.json();
  const items = `/api/shipments/${load.id}/items`;
  const transition = `/api/shipments/${load.id}/transition`;
  assert.equal((await call('PUT', items, 'quantity', { items: [{ orderItemId: item, quantity: 65 }] })).status, 409);
  assert.equal((await call('PUT', items, 'quantity', { items: [{ orderItemId: item, quantity: 50 }] })).status, 200);
  assert.equal((await call('POST', transition, 'seal', { action: 'seal' })).status, 200);
  const departure = await call('POST', transition, 'depart', { action: 'dispatch' });
  const retry = await call('POST', transition, 'depart', { action: 'dispatch' });
  assert.equal(departure.status, 200);
  assert.equal(retry.status, 200);
  const result = await departure.json();
  assert.deepEqual(await retry.json(), result);
  assert.equal(result.status, 'dispatched');
  assert.equal(result.items[0].quantity, 50);
  assert.equal((await pool.query("SELECT * FROM order_events WHERE type = 'SHIPMENT_DISPATCHED'")).rowCount, 1);
});

test('delivery receipts balance every manifest line, preserve dispatch totals, and replay once', postgres, async (t) => {
  const { pool, service, open, load, order, item, actor } = await fixture(t);
  const shipment = await open('TRK-1');
  await load(shipment, 50);
  await service.transition(actor, shipment.id, 'seal');
  await service.transition(actor, shipment.id, 'dispatch');
  const receipt = { receiverName: 'Receiving Desk', notes: 'Two chairs arrived damaged', items: [
    { orderItemId: item, deliveredQty: 48, damagedQty: 2, missingQty: 0 },
  ] };
  await assert.rejects(service.recordDelivery(actor, shipment.id, { ...receipt, items: [
    { ...receipt.items[0], deliveredQty: 47 },
  ] }, 'bad-total'), { status: 422, code: 'DELIVERY_QTY_MISMATCH' });
  const files = { photo: deliveryPhoto, 'signed-slip': signedDeliverySlip };
  const [saved, retry] = await Promise.all([
    service.recordDelivery(actor, shipment.id, receipt, 'delivery-1', files),
    service.recordDelivery(actor, shipment.id, receipt, 'delivery-1', files),
  ]);
  assert.deepEqual(saved, retry);
  assert.equal(saved.status, 'dispatched');
  assert.equal(saved.deliveryReceipt.outcome, 'delivery_exception');
  assert.equal(saved.deliveryReceipt.receiverName, 'Receiving Desk');
  assert.deepEqual(saved.deliveryReceipt.attachments, ['photo', 'signed-slip']);
  assert.equal((await pool.query('SELECT kind FROM shipment_delivery_evidence')).rowCount, 2);
  assert.deepEqual(saved.deliveryReceipt.items[0], { orderItemId: item, deliveredQty: 48, damagedQty: 2, missingQty: 0 });
  await assert.rejects(service.recordDelivery(actor, shipment.id, receipt, 'delivery-2'),
    { status: 409, code: 'DELIVERY_ALREADY_RECORDED' });
  const { rows: publicEvents } = await pool.query(
    "SELECT details FROM order_events WHERE type = 'SHIPMENT_DELIVERY_RECORDED' AND visibility = 'public'",
  );
  assert.equal(publicEvents.length, 1);
  assert.equal(publicEvents[0].details.damagedQty, 2);
  assert.equal(publicEvents[0].details.receiverName, undefined);
  assert.equal((await pool.query("SELECT * FROM order_events WHERE type = 'SHIPMENT_DELIVERY_DETAILS' AND visibility = 'staff'")).rowCount, 1);
  assert.equal((await service.list(order))[0].status, 'dispatched');
});

test('an intact delivery is recorded as delivered and cannot be recorded before departure', postgres, async (t) => {
  const { service, open, load, item, actor } = await fixture(t);
  const shipment = await open('TRK-2');
  await load(shipment, 25);
  const input = { receiverName: 'Dock Supervisor', items: [
    { orderItemId: item, deliveredQty: 25, damagedQty: 0, missingQty: 0 },
  ] };
  await assert.rejects(service.recordDelivery(actor, shipment.id, input, 'early'),
    { status: 409, code: 'SHIPMENT_NOT_DISPATCHED' });
  await service.transition(actor, shipment.id, 'seal');
  await service.transition(actor, shipment.id, 'dispatch');
  assert.equal((await service.recordDelivery(actor, shipment.id, input, 'intact')).deliveryReceipt.outcome, 'delivered');
});

test('a failed delivery audit rolls back the receipt and both evidence files', postgres, async (t) => {
  const { pool, service, open, load, item, actor } = await fixture(t, { rejectEvents: 'SHIPMENT_DELIVERY_DETAILS' });
  const shipment = await open('TRK-3');
  await load(shipment, 50);
  await service.transition(actor, shipment.id, 'seal');
  await service.transition(actor, shipment.id, 'dispatch');
  const input = { receiverName: 'Receiving Desk', items: [
    { orderItemId: item, deliveredQty: 50, damagedQty: 0, missingQty: 0 },
  ] };
  await assert.rejects(service.recordDelivery(actor, shipment.id, input, 'receipt-failed', {
    photo: deliveryPhoto, 'signed-slip': signedDeliverySlip,
  }), /audit writer is unavailable/);
  const { rows: [state] } = await pool.query(`
    SELECT (SELECT count(*)::int FROM shipment_delivery_receipts) AS receipts,
           (SELECT count(*)::int FROM shipment_delivery_items) AS items,
           (SELECT count(*)::int FROM shipment_delivery_evidence) AS files,
           (SELECT count(*)::int FROM order_events WHERE type = 'SHIPMENT_DELIVERY_RECORDED') AS public_events,
           (SELECT count(*)::int FROM idempotency_requests WHERE request_key = 'receipt-failed') AS replay_records
  `);
  assert.deepEqual(state, { receipts: 0, items: 0, files: 0, public_events: 0, replay_records: 0 });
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
