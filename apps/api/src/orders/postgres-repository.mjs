import { randomUUID } from 'node:crypto';

// Keep each order and all its item progress in a single SQL statement so list
// and detail responses cannot mix counts from different database snapshots.
const orderProjection = `
  SELECT o.id, o.customer_id AS "customerId", o.customer_name AS "customerName",
         o.reference, o.status, to_char(o.promised_date, 'YYYY-MM-DD') AS "promisedDate",
         o.confirmed_at AS "confirmedAt", items.value AS items
    FROM orders o
    CROSS JOIN LATERAL (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', i.id, 'productId', i.product_id, 'sku', i.sku, 'productName', i.product_name,
        'orderedQty', i.ordered_qty,
        'toProduce', i.ordered_qty - made.qty,
        'readyToLoad', made.qty - allocated.loaded - allocated.dispatched,
        'loaded', allocated.loaded, 'dispatched', allocated.dispatched
      ) ORDER BY i.id), '[]'::jsonb) AS value
      FROM order_items i
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(output.accepted_qty), 0) AS qty
        FROM production_batches b
        JOIN production_output output ON output.batch_id = b.id
        WHERE b.order_item_id = i.id
      ) made
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(j.quantity) FILTER (WHERE s.status IN ('open', 'sealed')), 0) AS loaded,
               COALESCE(SUM(j.quantity) FILTER (WHERE s.status = 'dispatched'), 0) AS dispatched
        FROM shipment_items j JOIN shipments s ON s.id = j.shipment_id
        WHERE j.order_item_id = i.id
      ) allocated
      WHERE i.order_id = o.id
    ) items`;

function mapOrder(row) {
  if (!row) return null;
  // PostgreSQL timestamps arrive as Date objects. Preserve the same JSON shape
  // for initial mutations and idempotent replies read back from JSONB.
  for (const item of row.items) {
    const counts = [item.toProduce, item.readyToLoad, item.loaded, item.dispatched];
    if (counts.some(n => !Number.isSafeInteger(n) || n < 0) || counts.reduce((a, b) => a + b, 0) !== item.orderedQty) {
      throw new Error('Order item progress is inconsistent with its ordered quantity.');
    }
  }
  return { ...row, confirmedAt: row.confirmedAt == null ? null : new Date(row.confirmedAt).toISOString() };
}

async function findOrder(client, { orderId, customerId }) {
  const { rows: [row] } = await client.query(`${orderProjection}
    WHERE o.id = $1::uuid AND ($2::uuid IS NULL OR o.customer_id = $2::uuid)`,
  [orderId, customerId ?? null]);
  return mapOrder(row);
}

export function appendOrderEvent(client, event) {
  return client.query(`INSERT INTO order_events (id, order_id, actor_id, type, visibility, details)
    VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
  [randomUUID(), event.orderId, event.actorId, event.type, event.visibility, JSON.stringify(event.details ?? {})]);
}

function eventMessage({ type, details }) {
  details = details && typeof details === 'object' ? details : {};
  // Never use arbitrary event notes or receiver details in customer-facing
  // strings. All display messages are derived from allowlisted event fields.
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const reference = typeof details.reference === 'string' && /^SHP-[0-9a-f-]{36}$/i.test(details.reference)
    ? ` ${details.reference}` : '';
  switch (type) {
    case 'ORDER_SUBMITTED': return 'Order submitted.';
    case 'ORDER_CONFIRMED': return 'Sales confirmed your order.';
    case 'OUTPUT_ACCEPTED': {
      const accepted = count(details.acceptedQty);
      return accepted === null ? 'Production output accepted.' : `${accepted} units accepted in production.`;
    }
    case 'SHIPMENT_DISPATCHED': {
      const items = Array.isArray(details.items) ? details.items : [];
      const quantities = items.map(i => count(i?.quantity));
      const total = quantities.reduce((sum, n) => sum + (n ?? 0), 0);
      return quantities.length && quantities.every(n => n !== null) && Number.isSafeInteger(total)
        ? `Shipment${reference} dispatched (${total} units).` : `Shipment${reference} dispatched.`;
    }
    case 'SHIPMENT_DELIVERY_RECORDED': {
      const delivered = count(details.deliveredQty);
      const damaged = count(details.damagedQty);
      const missing = count(details.missingQty);
      const result = details.outcome === 'delivery_exception' ? 'Delivery exception recorded' : 'Delivery recorded';
      return [delivered, damaged, missing].every(n => n !== null)
        ? `${result} for shipment${reference} (${delivered} delivered, ${damaged} damaged, ${missing} missing).`
        : `${result} for shipment${reference}.`;
    }
    case 'SHIPMENT_OPENED': return 'Shipment opened.';
    case 'SHIPMENT_MANIFEST_UPDATED': return 'Shipment manifest updated.';
    case 'SHIPMENT_SEALED': return 'Shipment sealed.';
    case 'SHIPMENT_CANCELLED': return 'Shipment cancelled.';
    case 'SHIPMENT_DELIVERY_DETAILS': return 'Private delivery details recorded.';
    default: return 'Order updated.';
  }
}

/** PostgreSQL implementation of the existing order service repository interface. */
export function createPostgresOrderRepository(pool) {
  return {
    findOrder: query => findOrder(pool, query),
    async listOrders({ customerId, status } = {}) {
      const { rows } = await pool.query(`${orderProjection}
        WHERE ($1::uuid IS NULL OR o.customer_id = $1::uuid)
          AND ($2::text IS NULL OR o.status = $2::text)
        ORDER BY o.created_at DESC, o.id`, [customerId ?? null, status ?? null]);
      return rows.map(mapOrder);
    },
    async listOrderEvents({ orderId, visibility }) {
      const { rows } = await pool.query(`SELECT id, order_id AS "orderId", actor_id AS "actorId", type,
        visibility, details, occurred_at AS "occurredAt" FROM order_events
        WHERE order_id = $1 AND ($2::text IS NULL OR visibility = $2)
        ORDER BY occurred_at DESC, id DESC`, [orderId, visibility ?? null]);
      return rows.map(({ details, ...event }) => ({
        ...event, occurredAt: new Date(event.occurredAt).toISOString(), message: eventMessage({ type: event.type, details }),
      }));
    },
    async listProducts() {
      const { rows } = await pool.query('SELECT id, sku, name FROM products ORDER BY sku, id');
      return rows;
    },
    async listCustomers() {
      const { rows } = await pool.query('SELECT id, name FROM customers ORDER BY name, id');
      return rows;
    },
    async withIdempotency({ actorId, action, key }, operation) {
      const client = await pool.connect();
      let releaseError;
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        const scope = [actorId, action, key];
        // Match the locking convention in dispatch/replay.mjs. Locks and writes
        // share this transaction; concurrent replays cannot duplicate events.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(scope)]);
        const { rows: [prior] } = await client.query(`SELECT fingerprint, response FROM idempotency_requests
          WHERE actor_id = $1 AND action = $2 AND request_key = $3`, scope);
        const tx = {
          async existingProductIds(ids) {
            const { rows } = await client.query('SELECT id FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR KEY SHARE', [ids]);
            return rows.map(row => row.id);
          },
          async customerExists(id) {
            const { rowCount } = await client.query('SELECT id FROM customers WHERE id = $1 FOR KEY SHARE', [id]);
            return rowCount === 1;
          },
          async insertSubmittedOrder({ customerId, reference, promisedDate, items }) {
            const id = randomUUID();
            const { rowCount } = await client.query(`INSERT INTO orders (id, customer_id, customer_name, reference, promised_date)
              SELECT $1::uuid, id, name, $3, $4::date FROM customers WHERE id = $2::uuid`,
            [id, customerId, reference, promisedDate]);
            if (rowCount !== 1) throw new Error('Customer was not available during submission.');
            for (const item of items) {
              const result = await client.query(`INSERT INTO order_items (id, order_id, product_id, sku, product_name, ordered_qty)
                SELECT $1::uuid, $2::uuid, id, sku, name, $4::integer FROM products WHERE id = $3::uuid`,
              [randomUUID(), id, item.productId, item.orderedQty]);
              if (result.rowCount !== 1) throw new Error('Product was not available during submission.');
            }
            return findOrder(client, { orderId: id });
          },
          async findOrderForUpdate(id) {
            const { rowCount } = await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [id]);
            return rowCount === 1 ? findOrder(client, { orderId: id }) : null;
          },
          async markConfirmed(id) {
            const { rowCount } = await client.query(`UPDATE orders SET status = 'confirmed', confirmed_at = now()
              WHERE id = $1 AND status = 'submitted'`, [id]);
            return rowCount === 1 ? findOrder(client, { orderId: id }) : null;
          },
          appendEvent: event => appendOrderEvent(client, event),
          saveReply: ({ fingerprint, response }) => client.query(`INSERT INTO idempotency_requests
            (actor_id, action, request_key, fingerprint, response) VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [...scope, fingerprint, JSON.stringify(response)]),
        };
        const result = await operation(tx, prior);
        // Failed service outcomes are never stored and cannot commit partial writes.
        await client.query(result?.status >= 200 && result.status < 300 ? 'COMMIT' : 'ROLLBACK');
        return result;
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { releaseError = rollbackError; }
        throw error;
      } finally {
        client.release(releaseError);
      }
    },
  };
}
