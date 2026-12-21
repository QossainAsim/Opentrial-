import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

export const demoActor = { id: '3b1fe849-6a85-4464-9f7a-33867f8d0001', role: 'dispatch' };
export const orderId = '3b1fe849-6a85-4464-9f7a-33867f8d0002';
const itemId = '3b1fe849-6a85-4464-9f7a-33867f8d0003';

export async function createDemoFixture(connectionString) {
  if (!connectionString) throw new Error('Set ORDERTRAIL_TEST_DATABASE_URL to a disposable PostgreSQL database.');
  const schema = `dispatch_demo_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  const close = async () => {
    try {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally { await admin.end(); }
  };
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`
      CREATE TABLE orders (id uuid PRIMARY KEY, status text NOT NULL, reference text NOT NULL, customer_name text NOT NULL);
      CREATE TABLE order_items (id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
        sku text NOT NULL, product_name text NOT NULL, ordered_qty integer NOT NULL);
      CREATE TABLE production_batches (id uuid PRIMARY KEY, order_item_id uuid NOT NULL REFERENCES order_items(id));
      CREATE TABLE production_output (batch_id uuid NOT NULL REFERENCES production_batches(id), accepted_qty integer NOT NULL);
      CREATE TABLE order_events (
        order_id uuid NOT NULL REFERENCES orders(id), actor_id uuid NOT NULL, type text NOT NULL,
        visibility text NOT NULL, details jsonb NOT NULL
      );
    `);
    for (const file of ['030_dispatch.sql', '040_idempotency.sql', '050_delivery_receipts.sql']) {
      await pool.query(await readFile(new URL(`../../db/migrations/${file}`, import.meta.url), 'utf8'));
    }
    const batchId = randomUUID();
    await pool.query("INSERT INTO orders VALUES ($1, 'confirmed', 'ORD-0100', 'Northline Furniture')", [orderId]);
    await pool.query("INSERT INTO order_items VALUES ($1, $2, 'CHR-01', 'Oak Chair', 100)", [itemId, orderId]);
    await pool.query('INSERT INTO production_batches VALUES ($1, $2)', [batchId, itemId]);
    await pool.query('INSERT INTO production_output VALUES ($1, 60)', [batchId]);
  } catch (error) {
    try { await close(); } catch { /* Preserve the cause of the setup error. */ }
    throw error;
  }

  return {
    pool,
    close,
    appendOrderEvent: (client, event) => client.query('INSERT INTO order_events VALUES ($1, $2, $3, $4, $5)',
      [event.orderId, event.actorId, event.type, event.visibility, event.details]),
    async orderResponse(path) {
      const order = { id: orderId, reference: 'ORD-0100', customerName: 'Northline Furniture', status: 'confirmed' };
      if (path === '/api/orders') return Response.json({ items: [order] });
      if (path !== `/api/orders/${orderId}`) return null;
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
        WHERE i.order_id = $1`, [orderId]);
      return Response.json({ ...order, items });
    },
  };
}
