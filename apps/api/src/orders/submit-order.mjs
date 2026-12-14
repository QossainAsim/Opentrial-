import { createHash } from 'node:crypto';
import { validateOrderInput } from './order-input.mjs';

const action = 'submit-order';
const messages = {
  SIGN_IN_REQUIRED: 'Sign in to submit an order.',
  FORBIDDEN: 'You cannot submit this order.',
  INVALID_FIELDS: 'Check the order fields and try again.',
  IDEMPOTENCY_KEY_REUSED: 'That request key belongs to a different order submission.',
};
const failure = (status, code, fields) => ({
  status,
  body: { error: { code, message: messages[code], ...(fields ? { details: { fields } } : {}) } },
});

/**
 * actor comes from the verified session, never from the request body.
 * repository.withIdempotency(scope, callback) must lock the actor/action/key
 * before reading a stored result, and commit successful replies, order/items,
 * and events together. Exceptions must roll back. Non-201 replies are not saved.
 */
export async function submitOrder({ actor, key, input, repository }) {
  if (!actor?.id) return failure(401, 'SIGN_IN_REQUIRED');
  if (!['customer', 'sales'].includes(actor.role)) return failure(403, 'FORBIDDEN');
  if (typeof key !== 'string' || !/^[!-~]{1,128}$/.test(key)) {
    return failure(422, 'INVALID_FIELDS', { idempotencyKey: 'Provide a valid Idempotency-Key.' });
  }

  const parsed = validateOrderInput(input);
  if (!parsed.ok) return failure(422, 'INVALID_FIELDS', parsed.fields);
  const { customerId: suppliedId, reference, promisedDate, items } = parsed.value;
  const sessionCustomer = actor.customerId?.toLowerCase();
  if (actor.role === 'customer' && (!sessionCustomer || (suppliedId && suppliedId !== sessionCustomer))) {
    return failure(403, 'FORBIDDEN');
  }
  const customerId = actor.role === 'customer' ? sessionCustomer : suppliedId;
  if (!customerId) return failure(422, 'INVALID_FIELDS', { customerId: 'Select a customer.' });

  const normalized = { customerId, reference, promisedDate, items: [...items].sort(
    (a, b) => a.productId.localeCompare(b.productId),
  ) };
  const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  return repository.withIdempotency({ actorId: actor.id, action, key }, async (tx, prior) => {
    if (prior) return prior.fingerprint === fingerprint
      ? prior.response : failure(409, 'IDEMPOTENCY_KEY_REUSED');
    const known = new Set(await tx.existingProductIds(items.map(({ productId }) => productId)));
    const fields = {};
    items.forEach(({ productId }, index) => {
      if (!known.has(productId)) fields['items.' + index + '.productId'] = 'Select an existing product.';
    });
    if (!(await tx.customerExists(customerId))) fields.customerId = 'Select an existing customer.';
    if (Object.keys(fields).length) return failure(422, 'INVALID_FIELDS', fields);
    const order = await tx.insertSubmittedOrder({ ...normalized, items });
    await tx.appendEvent({
      orderId: order.id, actorId: actor.id, type: 'ORDER_SUBMITTED', visibility: 'customer',
    });
    const response = { status: 201, body: order };
    await tx.saveReply({ fingerprint, response });
    return response;
  });
}
