import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (status, code, message, fields) => ({
  status,
  body: { error: { code, message, ...(fields ? { details: { fields } } : {}) } },
});

/**
 * The actor is supplied by the verified session. The repository must acquire
 * locks in this order: actor/action/key, then order row. Keep successful reply,
 * state transition and event in one transaction; roll back on exceptions.
 * findOrderForUpdate locks and returns the current order state. markConfirmed
 * updates only its submitted row and returns the updated order projection.
 */
export async function confirmOrder({ actor, orderId, key, input, repository }) {
  if (!actor?.id) return fail(401, 'SIGN_IN_REQUIRED', 'Sign in to confirm an order.');
  if (actor.role !== 'sales') return fail(403, 'FORBIDDEN', 'Only sales can confirm orders.');
  if (typeof orderId !== 'string' || !uuid.test(orderId)) {
    return fail(404, 'ORDER_NOT_FOUND', 'Order not found.');
  }
  if (typeof key !== 'string' || !/^[!-~]{1,128}$/.test(key)) {
    return fail(422, 'INVALID_FIELDS', 'Check the confirmation fields.', {
      idempotencyKey: 'Provide a valid Idempotency-Key.',
    });
  }
  if (input == null || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length) {
    return fail(422, 'INVALID_FIELDS', 'Confirmation requires an empty JSON object.');
  }
  const id = orderId.toLowerCase();
  const fingerprint = createHash('sha256').update(id).digest('hex');
  return repository.withIdempotency({ actorId: actor.id, action: 'confirm-order', key }, async (tx, prior) => {
    if (prior) return prior.fingerprint === fingerprint
      ? prior.response
      : fail(409, 'IDEMPOTENCY_KEY_REUSED', 'That request key belongs to a different confirmation.');
    const order = await tx.findOrderForUpdate(id);
    if (!order) return fail(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.status !== 'submitted') {
      return fail(409, 'ORDER_NOT_SUBMITTED', 'Only a submitted order can be confirmed.');
    }
    const updated = await tx.markConfirmed(id);
    if (!updated) throw new Error('Confirmation did not update the locked submitted order');
    await tx.appendEvent({ orderId: id, actorId: actor.id, type: 'ORDER_CONFIRMED', visibility: 'public' });
    const response = { status: 200, body: updated };
    await tx.saveReply({ fingerprint, response });
    return response;
  });
}
