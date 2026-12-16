const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => ({ status: 404, body: { error: { code: 'ORDER_NOT_FOUND', message: 'Order not found.' } } });

const publicItem = ({
  id, productId, sku, productName, orderedQty, toProduce, readyToLoad, loaded, dispatched,
}) => ({ id, productId, sku, productName, orderedQty, toProduce, readyToLoad, loaded, dispatched });
export const publicOrder = ({
  id, customerId, customerName, reference, status, promisedDate, confirmedAt, items,
}) => ({
  id, customerId, customerName, reference, status, promisedDate, confirmedAt,
  items: items.map(publicItem),
});
const eventView = ({ id, type, occurredAt, message, actorId }, isStaff) => ({
  id, type, occurredAt, message, ...(isStaff && actorId ? { actorId } : {}),
});

/**
 * findOrder must apply customerId when provided in the database query.
 * listOrderEvents returns newest first with a deterministic event ID tie-breaker
 * and applies visibility when provided. The customer view filters again so an
 * omitted adapter-side visibility condition cannot expose private events.
 */
export async function readOrder({ actor, orderId, repository, timeline = false }) {
  if (!actor?.id) {
    return { status: 401, body: { error: { code: 'SIGN_IN_REQUIRED', message: 'Sign in to view this order.' } } };
  }
  const isCustomer = actor.role === 'customer';
  const isStaff = ['sales', 'production', 'dispatch'].includes(actor.role);
  if (!isCustomer && !isStaff) {
    return { status: 403, body: { error: { code: 'FORBIDDEN', message: 'You cannot view this order.' } } };
  }
  if (typeof orderId !== 'string' || !uuid.test(orderId)) return notFound();
  if (isCustomer && (typeof actor.customerId !== 'string' || !uuid.test(actor.customerId))) return notFound();

  const id = orderId.toLowerCase();
  const customerId = isCustomer ? actor.customerId.toLowerCase() : undefined;
  const order = await repository.findOrder(isCustomer ? { orderId: id, customerId } : { orderId: id });
  if (!order || order.id !== id || (isCustomer && order.customerId !== customerId)) return notFound();
  if (!timeline) return { status: 200, body: publicOrder(order) };
  const rows = await repository.listOrderEvents(isCustomer ? { orderId: id, visibility: 'public' } : { orderId: id });
  const visible = rows.filter(row => row.orderId === id && (isStaff || row.visibility === 'public'));
  return { status: 200, body: { items: visible.map(row => eventView(row, isStaff)) } };
}
