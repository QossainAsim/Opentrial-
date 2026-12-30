const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const stages = ['toProduce', 'readyToLoad', 'loaded', 'dispatched'];
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const validSummary = order => order && typeof order.id === 'string' && uuid.test(order.id) &&
  typeof order.reference === 'string' && order.reference.trim() !== '' &&
  ['submitted', 'confirmed'].includes(order.status) &&
  validCount(order.orderedQty) && stages.every(key => validCount(order[key])) &&
  stages.reduce((sum, key) => sum + order[key], 0) === order.orderedQty;

export async function loadOrderHistory({ fetcher = fetch, signal } = {}) {
  try {
    const response = await fetcher('/api/orders', { credentials: 'same-origin', cache: 'no-store', signal });
    if (response.status === 401) return { kind: 'signed-out' };
    if (response.status === 403) return { kind: 'forbidden' };
    if (!response.ok) return { kind: 'error' };
    const data = await response.json();
    if (!Array.isArray(data?.items) || !data.items.every(validSummary) ||
        new Set(data.items.map(order => order.id.toLowerCase())).size !== data.items.length) return { kind: 'error' };
    // Keep only fields used by the list. Customer identity is determined by the server session.
    const orders = data.items.map(({ id, reference, status, promisedDate, orderedQty, dispatched }) =>
      ({ id, reference, status, promisedDate, orderedQty, dispatched }));
    return { kind: 'ready', orders };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    return { kind: 'error' };
  }
}

export function orderProgress(order) {
  if (order.status === 'submitted') return 'awaiting';
  if (order.orderedQty > 0 && order.dispatched === order.orderedQty) return 'dispatched';
  return 'confirmed';
}

export function filterOrders(orders, { search = '', status = 'all' } = {}) {
  const query = search.trim().toLowerCase();
  return orders.filter(order => (!query || order.reference.toLowerCase().includes(query)) &&
    (status === 'all' || orderProgress(order) === status));
}
