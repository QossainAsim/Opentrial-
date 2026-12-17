const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const roles = new Set(['customer', 'sales', 'production', 'dispatch']);
const statuses = new Set(['submitted', 'confirmed']);
const counters = ['orderedQty', 'toProduce', 'readyToLoad', 'loaded', 'dispatched'];
const failure = (status, code, message) => ({ status, body: { error: { code, message } } });

function orderSummary({ id, reference, customerId, customerName, status, promisedDate, confirmedAt, items }) {
  const totals = Object.fromEntries(counters.map(key => [key, 0]));
  for (const item of items) for (const key of counters) totals[key] += item[key];
  return { id, reference, customerId, customerName, status, promisedDate, confirmedAt, ...totals };
}

/**
 * listOrders must scope by verified customerId and status in the database,
 * return mapped order rows with item progress, and provide a stable row order.
 * Filtering again keeps a repository error from revealing another buyer's order.
 */
export async function listOrders({ actor, params, repository }) {
  if (!actor?.id) return failure(401, 'SIGN_IN_REQUIRED', 'Sign in to view orders.');
  if (!roles.has(actor.role)) return failure(403, 'FORBIDDEN', 'You cannot view orders.');
  const customer = actor.role === 'customer';
  if (customer && (typeof actor.customerId !== 'string' || !uuid.test(actor.customerId))) {
    return failure(403, 'FORBIDDEN', 'You cannot view orders.');
  }

  const values = params.getAll('status');
  if ([...params.keys()].some(key => key !== 'status') ||
      values.length > 1 || (values.length && !statuses.has(values[0]))) {
    return failure(400, 'INVALID_ORDER_FILTER', 'Use one status filter: submitted or confirmed.');
  }
  const query = {};
  if (customer) query.customerId = actor.customerId.toLowerCase();
  if (values.length) query.status = values[0];
  const orders = await repository.listOrders({ ...query });
  return {
    status: 200,
    body: { items: orders.filter(row =>
      (!customer || row.customerId === query.customerId) &&
      (!query.status || row.status === query.status)).map(orderSummary) },
  };
}
