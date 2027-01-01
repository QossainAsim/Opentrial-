import { randomUUID } from 'node:crypto';
import { deliveryInput, DispatchError, manifestItems, shipmentTransition, validId } from './rules.mjs';
import { replayOrRun } from './replay.mjs';
import { validateEvidence } from './delivery-evidence.mjs';

const shipmentProjection = `
  SELECT s.id, s.order_id AS "orderId", s.reference, s.truck_code AS "truckCode", s.destination,
         s.status, s.created_at AS "createdAt", s.dispatched_at AS "dispatchedAt",
         COALESCE(jsonb_agg(jsonb_build_object('orderItemId', i.order_item_id, 'quantity', i.quantity)
                    ORDER BY i.order_item_id) FILTER (WHERE i.order_item_id IS NOT NULL), '[]') AS items,
         (SELECT jsonb_build_object(
             'receiverName', r.receiver_name, 'notes', r.notes, 'outcome', r.outcome, 'recordedAt', r.recorded_at,
             'items', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                 'orderItemId', di.order_item_id, 'deliveredQty', di.delivered_qty,
                 'damagedQty', di.damaged_qty, 'missingQty', di.missing_qty
               ) ORDER BY di.order_item_id) FROM shipment_delivery_items di WHERE di.shipment_id = r.shipment_id), '[]'::jsonb),
             'attachments', COALESCE((SELECT jsonb_agg(e.kind ORDER BY e.kind) FROM shipment_delivery_evidence e
               WHERE e.shipment_id = r.shipment_id), '[]'::jsonb)
           ) FROM shipment_delivery_receipts r WHERE r.shipment_id = s.id) AS "deliveryReceipt"
    FROM shipments s LEFT JOIN shipment_items i ON i.shipment_id = s.id
`;

export function createDispatchService({ pool, appendOrderEvent }) {
  if (typeof appendOrderEvent !== 'function') throw new TypeError('Supply the shared order event writer.');
  const write = (actor, action, key, input, operation) => transaction(pool, (client) =>
    replayOrRun(client, actor, action, key, input, operation));

  return {
    async list(orderId) {
      const id = validId(orderId);
      await findOrder(pool, id);
      const { rows } = await pool.query(
        `${shipmentProjection} WHERE s.order_id = $1 GROUP BY s.id ORDER BY s.created_at DESC, s.id`, [id],
      );
      return rows;
    },

    async open(actorId, input, key) {
      const actor = validId(actorId);
      const orderId = validId(input.orderId);
      const truckCode = requiredText(input.truckCode, 'truckCode', 35);
      const destination = requiredText(input.destination, 'destination', 150);
      return write(actor, 'dispatch.open', key, [orderId, truckCode, destination], async (client) => {
        const order = await findOrder(client, orderId);
        if (order.status !== 'confirmed') {
          throw new DispatchError(409, 'ORDER_NOT_CONFIRMED', 'Sales must confirm this order before a load can open.');
        }
        const id = randomUUID();
        await client.query(
          `INSERT INTO shipments (id, order_id, reference, truck_code, destination)
           VALUES ($1, $2, $3, $4, $5)`, [id, orderId, `SHP-${id}`, truckCode, destination],
        );
        await appendOrderEvent(client, { orderId, actorId: actor, type: 'SHIPMENT_OPENED', visibility: 'staff', details: { shipmentId: id } });
        return shipmentView(client, id);
      });
    },

    async replaceManifest(actorId, shipmentId, items, key) {
      const actor = validId(actorId);
      const id = validId(shipmentId);
      const requested = manifestItems(items);
      return write(actor, 'dispatch.replaceManifest', key, [id, [...requested].sort()], async (client) => {
        const shipment = await lockShipment(client, id);
        if (shipment.status !== 'open') {
          throw new DispatchError(409, 'MANIFEST_LOCKED', 'Only an open load can be edited.');
        }
        const previous = await currentItems(client, id);
        const affected = [...new Set([...previous.keys(), ...requested.keys()])];
        await lockOrderItems(client, shipment.order_id, affected);

        // Re-read the committed totals after the shared order-item locks have been obtained.
        const available = await availabilityExcludingLoad(client, id, [...requested.keys()]);
        for (const [itemId, quantity] of requested) {
          const readyToLoad = available.get(itemId);
          if (quantity > readyToLoad) {
            throw new DispatchError(409, 'INSUFFICIENT_READY_QTY', `Only ${readyToLoad} units are ready for this load.`, { orderItemId: itemId, readyToLoad });
          }
        }

        if (previous.size !== requested.size || [...requested].some(([itemId, qty]) => previous.get(itemId) !== qty)) {
          await client.query('DELETE FROM shipment_items WHERE shipment_id = $1', [id]);
          if (requested.size) {
            await client.query(
              `INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
               SELECT $1, item_id, qty FROM unnest($2::uuid[], $3::integer[]) AS manifest(item_id, qty)`,
              [id, [...requested.keys()], [...requested.values()]],
            );
          }
          await appendOrderEvent(client, {
            orderId: shipment.order_id, actorId: actor, type: 'SHIPMENT_MANIFEST_UPDATED', visibility: 'staff', details: { shipmentId: id },
          });
        }
        return shipmentView(client, id);
      });
    },

    async transition(actorId, shipmentId, action, key) {
      const actor = validId(actorId);
      const id = validId(shipmentId);
      return write(actor, 'dispatch.transition', key, [id, action], async (client) => {
        const shipment = await lockShipment(client, id);
        const items = await currentItems(client, id);
        const next = shipmentTransition(shipment.status, action, items.size);
        await lockOrderItems(client, shipment.order_id, [...items.keys()]);
        const { rows: [updated] } = await client.query(
          `UPDATE shipments SET status = $2, dispatched_at = CASE WHEN $2 = 'dispatched' THEN now() ELSE NULL END
           WHERE id = $1 RETURNING reference, dispatched_at`, [id, next],
        );
        await appendOrderEvent(client, {
          orderId: shipment.order_id,
          actorId: actor,
          type: `SHIPMENT_${next.toUpperCase()}`,
          visibility: next === 'dispatched' ? 'public' : 'staff',
          details: {
            shipmentId: id,
            reference: updated.reference,
            items: [...items].map(([orderItemId, quantity]) => ({ orderItemId, quantity })),
            dispatchedAt: updated.dispatched_at,
          },
        });
        return shipmentView(client, id);
      });
    },

    async getDeliveryEvidence(shipmentId, kind) {
      const { rows: [file] } = await pool.query(
        'SELECT media_type AS "mediaType", content FROM shipment_delivery_evidence WHERE shipment_id = $1 AND kind = $2',
        [validId(shipmentId), kind],
      );
      if (!file) throw new DispatchError(404, 'DELIVERY_FILE_NOT_FOUND', 'Delivery attachment not found.');
      return file;
    },

    async recordDelivery(actorId, shipmentId, input, key, files) {
      const actor = validId(actorId);
      const id = validId(shipmentId);
      const receipt = deliveryInput(input);
      const evidence = validateEvidence(files);
      const normalized = [...receipt.items].sort(([a], [b]) => a.localeCompare(b));
      const fingerprint = [id, receipt.receiverName, receipt.notes, normalized];
      // Preserve the fingerprint of existing JSON-only delivery requests.
      if (evidence.length) fingerprint.push(evidence.map(({ kind, digest }) => [kind, digest]));
      return write(actor, 'dispatch.recordDelivery', key, fingerprint, async (client) => {
        const shipment = await lockShipment(client, id);
        if (shipment.status !== 'dispatched') {
          throw new DispatchError(409, 'SHIPMENT_NOT_DISPATCHED', 'Record delivery only after the truck has departed.');
        }
        const manifest = await currentItems(client, id);
        if (manifest.size !== receipt.items.size || [...manifest.keys()].some((itemId) => !receipt.items.has(itemId))) {
          throw new DispatchError(422, 'DELIVERY_ITEMS_MISMATCH', 'Provide a delivery count for every item on this truck.');
        }
        for (const [itemId, quantity] of manifest) {
          const counts = receipt.items.get(itemId);
          const total = counts.deliveredQty + counts.damagedQty + counts.missingQty;
          if (total !== quantity) {
            throw new DispatchError(422, 'DELIVERY_QTY_MISMATCH', `Delivery counts must add up to the ${quantity} units on this manifest.`, { orderItemId: itemId, manifestQty: quantity });
          }
        }
        const { rows: [existing] } = await client.query('SELECT shipment_id FROM shipment_delivery_receipts WHERE shipment_id = $1', [id]);
        if (existing) throw new DispatchError(409, 'DELIVERY_ALREADY_RECORDED', 'This truck already has a delivery receipt.');
        const outcome = [...receipt.items.values()].some((item) => item.damagedQty || item.missingQty)
          ? 'delivery_exception' : 'delivered';
        const { rows: [saved] } = await client.query(
          `INSERT INTO shipment_delivery_receipts (shipment_id, actor_id, receiver_name, notes, outcome)
           VALUES ($1, $2, $3, $4, $5) RETURNING recorded_at`, [id, actor, receipt.receiverName, receipt.notes, outcome],
        );
        for (const [orderItemId, counts] of receipt.items) {
          await client.query(
            `INSERT INTO shipment_delivery_items (shipment_id, order_item_id, delivered_qty, damaged_qty, missing_qty)
             VALUES ($1, $2, $3, $4, $5)`,
            [id, orderItemId, counts.deliveredQty, counts.damagedQty, counts.missingQty],
          );
        }
        for (const { kind, mediaType, bytes } of evidence) {
          await client.query(
            'INSERT INTO shipment_delivery_evidence (shipment_id, kind, media_type, content) VALUES ($1, $2, $3, $4)',
            [id, kind, mediaType, bytes],
          );
        }
        const totals = [...receipt.items.values()].reduce((sum, item) => ({
          deliveredQty: sum.deliveredQty + item.deliveredQty,
          damagedQty: sum.damagedQty + item.damagedQty,
          missingQty: sum.missingQty + item.missingQty,
        }), { deliveredQty: 0, damagedQty: 0, missingQty: 0 });
        const common = { shipmentId: id, reference: shipment.reference, outcome, recordedAt: saved.recorded_at, ...totals };
        await appendOrderEvent(client, {
          orderId: shipment.order_id, actorId: actor, type: 'SHIPMENT_DELIVERY_RECORDED', visibility: 'public', details: common,
        });
        await appendOrderEvent(client, {
          orderId: shipment.order_id, actorId: actor, type: 'SHIPMENT_DELIVERY_DETAILS', visibility: 'staff',
          details: { ...common, receiverName: receipt.receiverName, notes: receipt.notes,
            items: [...receipt.items].map(([orderItemId, counts]) => ({ orderItemId, ...counts })) },
        });
        return shipmentView(client, id);
      });
    },
  };
}

async function transaction(pool, operation) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); }
    catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

function requiredText(value, field, length) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > length) {
    throw new DispatchError(422, 'INVALID_SHIPMENT_FIELD', `Enter ${field} using 1 to ${length} characters.`, { field });
  }
  return value.trim();
}

async function findOrder(client, orderId) {
  const { rows: [order] } = await client.query('SELECT status FROM orders WHERE id = $1', [orderId]);
  if (!order) throw new DispatchError(404, 'ORDER_NOT_FOUND', 'Order not found.');
  return order;
}

async function lockShipment(client, id) {
  const { rows: [shipment] } = await client.query('SELECT order_id, reference, status FROM shipments WHERE id = $1 FOR UPDATE', [id]);
  if (!shipment) throw new DispatchError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found.');
  return shipment;
}

async function lockOrderItems(client, orderId, ids) {
  if (!ids.length) return;
  const { rows } = await client.query(
    'SELECT id FROM order_items WHERE order_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE', [orderId, ids],
  );
  if (rows.length !== ids.length) {
    throw new DispatchError(422, 'ORDER_ITEM_MISMATCH', 'Every manifest item must belong to this order.');
  }
}

async function currentItems(client, shipmentId) {
  const { rows } = await client.query(
    'SELECT order_item_id, quantity FROM shipment_items WHERE shipment_id = $1 ORDER BY order_item_id', [shipmentId],
  );
  return new Map(rows.map((row) => [row.order_item_id, row.quantity]));
}

async function availabilityExcludingLoad(client, shipmentId, ids) {
  if (!ids.length) return new Map();
  const { rows } = await client.query(`
    WITH accepted AS (
      SELECT b.order_item_id, SUM(o.accepted_qty) AS qty
        FROM production_batches b JOIN production_output o ON o.batch_id = b.id
       WHERE b.order_item_id = ANY($2::uuid[]) GROUP BY b.order_item_id
    ), allocated AS (
      SELECT i.order_item_id, SUM(i.quantity) AS qty
        FROM shipment_items i JOIN shipments s ON s.id = i.shipment_id
       WHERE i.order_item_id = ANY($2::uuid[]) AND s.id <> $1 AND s.status IN ('open','sealed','dispatched')
       GROUP BY i.order_item_id
    )
    SELECT items.id, GREATEST(0, COALESCE(a.qty, 0) - COALESCE(r.qty, 0)) AS available
      FROM order_items items LEFT JOIN accepted a ON a.order_item_id = items.id
      LEFT JOIN allocated r ON r.order_item_id = items.id
     WHERE items.id = ANY($2::uuid[])
  `, [shipmentId, ids]);
  return new Map(rows.map((row) => [row.id, Number(row.available)]));
}

async function shipmentView(client, shipmentId) {
  const { rows: [shipment] } = await client.query(`${shipmentProjection} WHERE s.id = $1 GROUP BY s.id`, [shipmentId]);
  return shipment;
}
