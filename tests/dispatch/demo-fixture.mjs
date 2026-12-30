import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

export const demoActor = { id: '3b1fe849-6a85-4464-9f7a-33867f8d0001', role: 'dispatch' };
export const orderId = '3b1fe849-6a85-4464-9f7a-33867f8d0002';
const itemId = '3b1fe849-6a85-4464-9f7a-33867f8d0003';
export const customerId = '3b1fe849-6a85-4464-9f7a-33867f8d0004';

export async function createDemoFixture(connectionString, { persistForReleaseTest = false } = {}) {
  if (!connectionString) throw new Error('Set ORDERTRAIL_TEST_DATABASE_URL to a disposable PostgreSQL database.');
  const schema = persistForReleaseTest ? 'dispatch_release_test' : `dispatch_demo_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  const batchId = '3b1fe849-6a85-4464-9f7a-33867f8d0005';
  const addAcceptedOutput = (quantity) => pool.query('INSERT INTO production_output VALUES ($1, $2)', [batchId, quantity]);
  const close = async () => {
    try {
      await pool.end();
      if (!persistForReleaseTest) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally { await admin.end(); }
  };
  try {
    const { rows: [schemaState] } = await admin.query('SELECT to_regnamespace($1) IS NOT NULL AS exists', [schema]);
    if (!schemaState.exists) await initializeFixture(pool, schema, batchId);
  } catch (error) {
    try { await close(); } catch { /* Preserve the cause of the setup error. */ }
    throw error;
  }

  const orderRepository = {
    async findOrder({ orderId: id, customerId: owner, status }) {
      const { rows: [order] } = await pool.query(`
        SELECT id, reference, customer_name AS "customerName", customer_id AS "customerId", status
        FROM orders WHERE id = $1 AND ($2::uuid IS NULL OR customer_id = $2)
          AND ($3::text IS NULL OR status = $3)`, [id, owner ?? null, status ?? null]);
      if (!order) return null;
      const { rows: items } = await pool.query(`
        SELECT i.id, i.sku, i.product_name AS "productName", i.ordered_qty AS "orderedQty",
               (i.ordered_qty - made.qty)::int AS "toProduce",
               (made.qty - allocated.loaded - allocated.dispatched)::int AS "readyToLoad",
               allocated.loaded::int, allocated.dispatched::int
        FROM order_items i
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(o.accepted_qty), 0) AS qty FROM production_batches b
          JOIN production_output o ON o.batch_id = b.id WHERE b.order_item_id = i.id
        ) made
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(j.quantity) FILTER (WHERE s.status IN ('open', 'sealed')), 0) AS loaded,
                 COALESCE(SUM(j.quantity) FILTER (WHERE s.status = 'dispatched'), 0) AS dispatched
          FROM shipment_items j JOIN shipments s ON s.id = j.shipment_id WHERE j.order_item_id = i.id
        ) allocated
        WHERE i.order_id = $1`, [id]);
      return { ...order, items };
    },
    async listOrders(query) {
      const order = await orderRepository.findOrder({ orderId, ...query });
      return order ? [order] : [];
    },
    async listOrderEvents({ orderId: id, visibility }) {
      const { rows } = await pool.query(`
        SELECT id, order_id AS "orderId", actor_id AS "actorId", occurred_at AS "occurredAt", type, visibility, details
        FROM order_events WHERE order_id = $1 AND ($2::text IS NULL OR visibility = $2)
        ORDER BY occurred_at DESC, id DESC`, [id, visibility ?? null]);
      return rows.map(({ details, ...event }) => ({ ...event, message: shipmentMessage(event.type, details) }));
    },
  };
  return {
    pool,
    close,
    addAcceptedOutput,
    orderRepository,
    appendOrderEvent: (client, event) => client.query(
      'INSERT INTO order_events (order_id, actor_id, type, visibility, details) VALUES ($1, $2, $3, $4, $5)',
      [event.orderId, event.actorId, event.type, event.visibility, event.details]),
  };
}

async function initializeFixture(pool, schema, batchId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`
      CREATE TABLE orders (id uuid PRIMARY KEY, status text NOT NULL, reference text NOT NULL, customer_name text NOT NULL, customer_id uuid NOT NULL);
      CREATE TABLE order_items (id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
        sku text NOT NULL, product_name text NOT NULL, ordered_qty integer NOT NULL);
      CREATE TABLE production_batches (id uuid PRIMARY KEY, order_item_id uuid NOT NULL REFERENCES order_items(id));
      CREATE TABLE production_output (batch_id uuid NOT NULL REFERENCES production_batches(id), accepted_qty integer NOT NULL);
      CREATE TABLE order_events (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, occurred_at timestamptz NOT NULL DEFAULT now(),
        order_id uuid NOT NULL REFERENCES orders(id), actor_id uuid NOT NULL, type text NOT NULL,
        visibility text NOT NULL, details jsonb NOT NULL
      );
    `);
    for (const file of ['030_dispatch.sql', '040_idempotency.sql', '050_delivery_receipts.sql']) {
      await client.query(await readFile(new URL(`../../db/migrations/${file}`, import.meta.url), 'utf8'));
    }
    await client.query("INSERT INTO orders VALUES ($1, 'confirmed', 'ORD-0100', 'Northline Furniture', $2)", [orderId, customerId]);
    await client.query("INSERT INTO order_items VALUES ($1, $2, 'CHR-01', 'Oak Chair', 100)", [itemId, orderId]);
    await client.query('INSERT INTO production_batches VALUES ($1, $2)', [batchId, itemId]);
    await client.query('INSERT INTO production_output VALUES ($1, 60)', [batchId]);
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* Preserve the cause of the setup error. */ }
    throw error;
  } finally {
    client.release();
  }
}

function shipmentMessage(type, details) {
  if (type === 'SHIPMENT_DISPATCHED') return `Shipment ${details.reference} departed.`;
  if (type === 'SHIPMENT_DELIVERY_RECORDED') {
    return `Shipment ${details.reference}: ${details.deliveredQty} delivered, ${details.damagedQty} damaged, ${details.missingQty} missing.`;
  }
  return 'Shipment activity recorded.';
}
